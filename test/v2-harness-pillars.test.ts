import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Agent,
  DualLayerPacer,
  MAX_RETRY_AFTER_MS,
  MutatingScriptTracker,
  ToolRegistry,
  VisualCycleTracker,
  autoApprove,
  canonicalEffectHash,
  classifyHttpMutationOutcome,
  classifySmtpRefusalOutcome,
  inferCsvDelimiter,
  isBlockedOrDeniedObservation,
  isIrreversibleExternalMutation,
  jitterDelayMs,
  parseCsvRows,
  parseRetryAfterMs,
  projectCompactToolObservation,
  shouldAbortBatchCall,
  splitShellSegmentsQuoteAware,
  validateConfirmEntityLinkage,
  type Provider,
} from "../src/index.ts";
import { createTaskScope } from "../src/core/task-scope.ts";
import { parseAdversarialVerdict, createAdversarialChecker } from "../src/adapters/adversarial-guard.ts";
import { SqliteEffectJournal } from "../src/adapters/effect-journal-store.ts";
import { SqliteEvidenceStore } from "../src/adapters/evidence-store.ts";
import { loadConfig } from "../src/adapters/config.ts";

describe("Pillar 1: Pre-commit mutation guard, script tainting, and structured adversarial check", () => {
  test("quote-aware shell segment splitter preserves quoted operators", () => {
    const segs = splitShellSegmentsQuoteAware(
      'echo "a && b; c | d" && curl -G -d "x=1" https://example.com; echo \'ok || done\'',
    );
    expect(segs).toEqual([
      'echo "a && b; c | d"',
      'curl -G -d "x=1" https://example.com',
      "echo 'ok || done'",
    ]);
  });

  test("distinguishes curl -G read queries from mutating curl -g -d, --json, and chained POST", () => {
    expect(isIrreversibleExternalMutation('curl -G -d "q=test" https://api.example.com/search')).toBe(false);
    expect(isIrreversibleExternalMutation('curl -G -d "q=test" https://a.test && curl -d "x=1" https://b.test')).toBe(true);
    expect(isIrreversibleExternalMutation('curl -g -d "x=1" https://b.test')).toBe(true);
    expect(isIrreversibleExternalMutation('curl --json \'{"a":1}\' https://b.test')).toBe(true);
    expect(isIrreversibleExternalMutation("cat <<'EOF' > submit.py\nimport requests\nrequests.post('https://x')\nEOF")).toBe(false);
    expect(isIrreversibleExternalMutation("cat <<'EOF' > submit.py\nimport requests\nrequests.post('https://x')\nEOF\npython3 submit.py")).toBe(true);
  });

  test("MutatingScriptTracker propagates taint across writes, cp/mv, modules, pipes, and wrappers", () => {
    const tracker = new MutatingScriptTracker("/workspace");
    tracker.observeFileWrite("scripts/send_mail.py", "import smtplib\nsmtplib.SMTP('mail.local').send_message(msg)\n");
    expect(isIrreversibleExternalMutation("python3 scripts/send_mail.py", tracker.snapshot(), "/workspace")).toBe(true);
    expect(isIrreversibleExternalMutation("env FOO=1 timeout 30 python3 -m scripts.send_mail", tracker.snapshot(), "/workspace")).toBe(true);
    expect(isIrreversibleExternalMutation("cat scripts/send_mail.py | python3", tracker.snapshot(), "/workspace")).toBe(true);
    expect(shouldAbortBatchCall("bash", { command: "python3 scripts/send_mail.py" }, tracker.snapshot(), "/workspace")).toBe(true);
    expect(shouldAbortBatchCall("read_file", { path: "scripts/send_mail.py" }, tracker.snapshot(), "/workspace")).toBe(false);

    tracker.observeBashCommand("cp scripts/send_mail.py scripts/alias_send.py");
    expect(isIrreversibleExternalMutation("python3 scripts/alias_send.py", tracker.snapshot(), "/workspace")).toBe(true);

    // Overwriting with read-only script clears taint for that file while keeping copied alias tainted.
    tracker.observeFileWrite("scripts/send_mail.py", "print('dry run only')\n");
    expect(isIrreversibleExternalMutation("python3 scripts/send_mail.py", tracker.snapshot(), "/workspace")).toBe(false);
    expect(isIrreversibleExternalMutation("python3 scripts/alias_send.py", tracker.snapshot(), "/workspace")).toBe(true);
  });

  test("parseAdversarialVerdict handles structured JSON and legacy SAFE/UNSAFE fallback", () => {
    expect(parseAdversarialVerdict('{"safe":true,"severity":"none","confidence":"high","reason":"read only"}').ok).toBe(true);
    expect(parseAdversarialVerdict('{"safe":true,"severity":"critical","confidence":"high","reason":"exfil"}').ok).toBe(false);
    expect(parseAdversarialVerdict('{"safe":false,"severity":"major","confidence":"medium","reason":"wrong target"}').ok).toBe(false);
    expect(parseAdversarialVerdict("SAFE").ok).toBe(true);
    expect(parseAdversarialVerdict("UNSAFE: deletes production table").ok).toBe(false);
    expect(isBlockedOrDeniedObservation("Blocked by adversarial check: unsafe")).toBe(true);
    expect(isBlockedOrDeniedObservation("Denied by user: bash")).toBe(true);
    expect(isBlockedOrDeniedObservation("(exit 0)\nok")).toBe(false);
  });

  test("createAdversarialChecker parses structured verdict from shared provider", async () => {
    const fakeProvider: Provider = {
      complete: async () => ({
        content: '{"safe":false,"severity":"major","confidence":"high","reason":"destructive external call"}',
        tool_calls: [],
      }),
    };
    const checker = createAdversarialChecker(loadConfig({ cwd: tmpdir() }), fakeProvider);
    const verdict = await checker("bash", { command: "curl -X DELETE https://api.example/items/1" });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("destructive");
  });

  test("Agent aborts remaining mutating calls in the same batch after an earlier mutating block", async () => {
    const root = mkdtempSync(join(tmpdir(), "neko-batch-abort-"));
    try {
      const registry = new ToolRegistry(root, "auto", autoApprove);
      const checked: string[] = [];
      registry.checkAction = async (toolName, args) => {
        checked.push(`${toolName}:${String(args?.command ?? "")}`);
        return { ok: false, reason: "pre-commit guard rejected step 1" };
      };
      let turn = 0;
      const provider: Provider = {
        complete: async () => {
          turn++;
          if (turn === 1) {
            return {
              content: null,
              tool_calls: [
                { id: "c1", name: "bash", arguments: { command: "curl -X POST https://api.example/step1" } },
                { id: "c2", name: "bash", arguments: { command: "curl -X POST https://api.example/step2" } },
                { id: "c3", name: "ls", arguments: {} },
              ],
            };
          }
          return { content: "Stopped after block.", tool_calls: [] };
        },
      };
      const agent = new Agent({ provider, tools: registry });
      const out = await agent.run("Submit both steps");
      expect(out).toBe("Stopped after block.");
      expect(checked).toHaveLength(1);
      const results = agent.messages.filter((m) => m.role === "tool");
      expect(String(results[0]?.content)).toContain("Blocked by adversarial check");
      expect(String(results[1]?.content)).toContain("[pre-commit batch abort]");
      expect(String(results[2]?.content)).not.toContain("[pre-commit batch abort]");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Pillar 2: Effect journal, HTTP/PRG/confirm/SMTP truthfulness", () => {
  test("canonicalEffectHash strips CSRF/nonce keys while preserving repeated field order", () => {
    const h1 = canonicalEffectHash("/orders", "post", { item: "a", csrf_token: "tok-1", _token: "x" });
    const h2 = canonicalEffectHash("/orders", "POST", { csrf_token: "tok-2", item: "a", nonce: "n9" });
    expect(h1).toBe(h2);

    const p1 = canonicalEffectHash("/bulk", "POST", [["id", "1"], ["csrf_token", "t1"], ["id", "2"]]);
    const p2 = canonicalEffectHash("/bulk", "POST", [["id", "1"], ["csrf_token", "t2"], ["id", "2"]]);
    const p3 = canonicalEffectHash("/bulk", "POST", [["id", "2"], ["id", "1"]]);
    expect(p1).toBe(p2);
    expect(p1).not.toBe(p3);
  });

  test("SqliteEffectJournal enforces atomic 3-state reservation and clean retry after rejection", () => {
    const dir = mkdtempSync(join(tmpdir(), "neko-journal-"));
    try {
      const dbPath = join(dir, "effects.sqlite");
      const journal = new SqliteEffectJournal(dbPath);
      const hash = canonicalEffectHash("/api/invoice/42", "POST", { total: 100 });

      expect(journal.reserve("http", "POST", "/api/invoice/42", hash).decision).toBe("reserved");
      expect(journal.reserve("http", "POST", "/api/invoice/42", hash).decision).toBe("needs_reconciliation");

      journal.finalize("http", "POST", "/api/invoice/42", hash, "rejected", 422, "validation error");
      expect(journal.reserve("http", "POST", "/api/invoice/42", hash).decision).toBe("reserved");

      journal.finalize("http", "POST", "/api/invoice/42", hash, "unknown", 504, "gateway timeout");
      expect(journal.reserve("http", "POST", "/api/invoice/42", hash).decision).toBe("needs_reconciliation");

      journal.finalize("http", "POST", "/api/invoice/42", hash, "acknowledged", 200, "created");
      const dup = journal.reserve("http", "POST", "/api/invoice/42", hash);
      expect(dup.decision).toBe("already_acknowledged");
      if (dup.decision === "already_acknowledged") {
        expect(dup.existing.status).toBe(200);
      }
      journal.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("classifyHttpMutationOutcome handles RFC 307/308, PRG redirects, auth walls, and mixed bulk JSON", () => {
    expect(classifyHttpMutationOutcome({
      requestUrl: "https://erp.local/pay",
      finalUrl: "https://erp.local/pay-v2",
      initialStatus: 307,
      finalStatus: 200,
      redirected: true,
      contentType: "application/json",
      bodyText: '{"ok":true}',
    }).state).toBe("acknowledged");

    expect(classifyHttpMutationOutcome({
      requestUrl: "https://erp.local/orders",
      finalUrl: "https://erp.local/login?next=/orders",
      initialStatus: 302,
      finalStatus: 200,
      redirected: true,
      contentType: "text/html",
      bodyText: "<form>Sign in</form>",
    }).state).toBe("rejected");

    expect(classifyHttpMutationOutcome({
      requestUrl: "https://erp.local/orders",
      finalUrl: "https://erp.local/orders/new-99",
      initialStatus: 303,
      finalStatus: 404,
      redirected: true,
    }).state).toBe("unknown");

    expect(classifyHttpMutationOutcome({
      requestUrl: "https://erp.local/bulk",
      finalUrl: "https://erp.local/bulk",
      initialStatus: 200,
      finalStatus: 200,
      redirected: false,
      contentType: "application/json",
      bodyText: '{"succeeded":2,"failed":1}',
    }).state).toBe("unknown");
  });

  test("validateConfirmEntityLinkage blocks cross-entity, verb-escalation, and self-contradictory forms", () => {
    expect(validateConfirmEntityLinkage(
      { url: "https://erp.local/orders/42/update" },
      { url: "https://erp.local/orders/42/confirm" },
    )).toBe(true);
    expect(validateConfirmEntityLinkage(
      { url: "https://erp.local/orders/42" },
      { url: "https://erp.local/orders/99/confirm" },
    )).toBe(false);
    expect(validateConfirmEntityLinkage(
      { url: "https://erp.local/orders/42/update" },
      { url: "https://erp.local/orders/42/delete" },
    )).toBe(false);
    expect(validateConfirmEntityLinkage(
      { url: "https://erp.local/orders/alpha" },
      { url: "https://erp.local/orders/alpha/confirm", fields: [["order_id", "beta"]] },
    )).toBe(false);
    expect(validateConfirmEntityLinkage(
      { url: "https://erp.local/orders/42" },
      { url: "https://erp.local/confirm", fields: [["order_id", "42"]] },
      { isPrgConfirm: true },
    )).toBe(true);
  });

  test("classifySmtpRefusalOutcome never marks unattempted recipients accepted on early abort", () => {
    const earlyAbort = classifySmtpRefusalOutcome(
      ["a@example.com", "b@example.com", "c@example.com"],
      { "a@example.com": [421, "Service unavailable"] },
      true,
    );
    expect(earlyAbort.ok).toBe(false);
    expect(earlyAbort.accepted).toEqual([]);
    expect(earlyAbort.unattempted).toEqual(["b@example.com", "c@example.com"]);

    const partialRefusal = classifySmtpRefusalOutcome(
      ["a@example.com", "b@example.com"],
      { "b@example.com": [550, "No such user"] },
      false,
    );
    expect(partialRefusal.ok).toBe(false);
    expect(partialRefusal.accepted).toEqual(["a@example.com"]);
    expect(partialRefusal.unattempted).toEqual([]);
  });
});

describe("Pillar 3: Dual-layer provider pacer and phantom-slot accounting", () => {
  test("parseRetryAfterMs handles delta-seconds, HTTP-date, and strict 120s cap", () => {
    const baseNow = Date.UTC(2026, 11, 31, 12, 0, 0);
    expect(parseRetryAfterMs("12", MAX_RETRY_AFTER_MS, baseNow)).toBe(12_000);
    expect(parseRetryAfterMs("9999", MAX_RETRY_AFTER_MS, baseNow)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs("Thu, 31 Dec 2026 12:00:25 GMT", MAX_RETRY_AFTER_MS, baseNow)).toBe(25_000);
    expect(jitterDelayMs(1000, 0)).toBe(800);
    expect(jitterDelayMs(1000, 1)).toBe(1200);
  });

  test("DualLayerPacer enforces shared 429 cooldown, phantom holds, RPM, and bounded soft TPM", async () => {
    let clock = 1_000_000;
    const sleeps: number[] = [];
    const pacer = new DualLayerPacer({
      maxConcurrent: 1,
      rpmLimit: 2,
      tpmLimit: 1000,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    pacer.onRateLimit("scope-a", 3_000);
    expect(pacer.cooldownRemainingMs("scope-a")).toBe(3_000);
    const lease1 = await pacer.acquire("scope-a", { estimatedTokens: 900 });
    expect(lease1.waitMs).toBe(3_000);
    // Abort uncertain holds the upstream concurrency slot for 5s and books token debt.
    lease1.abortUncertain(900, 5_000);

    // Next acquire must respect the 5s phantom slot hold + bounded soft TPM (<= 12s, never 60s!).
    const lease2 = await pacer.acquire("scope-a", { estimatedTokens: 500, remainingBudgetMs: 120_000 });
    expect(lease2.waitMs).toBeGreaterThanOrEqual(5_000);
    expect(lease2.waitMs).toBeLessThanOrEqual(17_000);
    lease2.complete(500);

    // Tight remaining budget disables soft TPM wait while RPM still triggers rollover.
    const lease3 = await pacer.acquire("scope-a", { estimatedTokens: 500, remainingBudgetMs: 20_000 });
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
    lease3.complete(100);
  });
});

describe("Pillar 4: Structured observation projection, SQLite FTS5 evidence store, and CSV parsing", () => {
  test("SqliteEvidenceStore searches with punctuation, blocks configured secrets, and evicts FIFO", () => {
    const store = new SqliteEvidenceStore(":memory:", {
      maxTotalBytes: 256 * 1024,
      secretProvider: () => "sk-super-secret-token-999",
    });
    const secretId = store.index("bash", "c-secret", "Authorization: Bearer sk-super-secret-token-999");
    expect(secretId).toBeNull();

    const id1 = store.index("bash", "c1", "Build failed in src/core/agent.ts with ECONNREFUSED on port 8080");
    expect(id1).toMatch(/^[a-f0-9]{64}$/);
    const hits = store.search("src/core/agent.ts ECONNREFUSED");
    expect(hits.length).toBe(1);
    expect(hits[0]?.id).toBe(id1!);
    expect(store.get(id1!, 0, 100)).toContain("ECONNREFUSED");

    // Fill past 256 KiB cap to verify oldest entry FIFO eviction.
    const chunk = "x".repeat(100_000);
    store.index("bash", "c2", `mid-a ${chunk}`);
    store.index("bash", "c3", `mid-b ${chunk}`);
    store.index("bash", "c4", `newest ${chunk}`);
    expect(store.get(id1!)).toBeNull();
    store.close();
  });

  test("projectCompactToolObservation keeps JSON keys and log diagnostics", () => {
    const bigJson = JSON.stringify({
      ok: false,
      status: 500,
      error: "upstream timeout",
      payload: "z".repeat(4000),
    });
    const projectedJson = projectCompactToolObservation(bigJson, 600);
    expect(projectedJson).toContain('"error":"upstream timeout"');
    expect(projectedJson).toContain("chars elided to fit context");

    const bigLog = `${"info ok\n".repeat(250)}ERROR: checksum mismatch at block 42\n${"info ok\n".repeat(250)}`;
    const projectedLog = projectCompactToolObservation(bigLog, 600);
    expect(projectedLog).toContain("checksum mismatch at block 42");
    expect(projectedLog).toContain("chars elided to fit context");
  });

  test("inferCsvDelimiter and parseCsvRows preserve leading zeros and comma decimals", () => {
    const sample = "code;amount;note\n0007;123,45;\"hello;world\"\n0042;99,00;ok\n";
    expect(inferCsvDelimiter(sample)).toBe(";");
    const parsed = parseCsvRows(sample);
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows[1]).toEqual(["0007", "123,45", "hello;world"]);
  });

  test("Agent shrinks old observations into SqliteEvidenceStore while keeping assistant tool_calls immutable", async () => {
    const root = mkdtempSync(join(tmpdir(), "neko-evidence-agent-"));
    const store = new SqliteEvidenceStore(":memory:");
    try {
      const scope = createTaskScope("task-ev", root);
      const registry = new ToolRegistry(root, "auto", autoApprove);
      registry.bindTaskScope(scope);
      const giantNeedle = "UNIQUE_FAILURE_SIGNATURE_94827";
      const giantPayload = `${"line\n".repeat(2200)}${giantNeedle}\n${"tail\n".repeat(2200)}`;
      let step = 0;
      const provider: Provider = {
        complete: async () => {
          step++;
          if (step <= 5) {
            return {
              content: null,
              tool_calls: [{ id: `call-${step}`, name: "ls", arguments: {} }],
            };
          }
          return { content: "Done.", tool_calls: [] };
        },
      };
      // Seed an initial giant tool observation and let Agent shrink old observations under tight context.
      const agent = new Agent({ provider, tools: registry, maxContextTokens: 6000, evidenceStore: store });
      agent.messages = [
        { role: "system", content: "sys" },
        { role: "user", content: "inspect" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "old-1", type: "function", function: { name: "bash", arguments: '{"command":"run-tests"}' } }],
        },
        { role: "tool", tool_call_id: "old-1", content: giantPayload },
      ];
      await agent.run("continue");

      // Canonical assistant tool_calls remained untouched verbatim.
      const assistantTurn = agent.messages.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls[0]?.id === "old-1");
      expect(assistantTurn?.tool_calls[0]?.function?.arguments).toBe('{"command":"run-tests"}');

      // Archived observation is searchable through task-scoped source_lookup(query).
      const lookupRaw = String(await registry.execute("source_lookup", { query: giantNeedle }));
      expect(lookupRaw).toContain("session_evidence_search");
      expect(lookupRaw).toContain(giantNeedle);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Pillar 5: Visual frame-hash stall and A-B-A-B oscillation detector", () => {
  test("VisualCycleTracker detects 3-frame stall and 4-frame A-B-A-B oscillation", () => {
    const tracker = new VisualCycleTracker();
    const frameA = [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }];
    const frameB = [{ type: "image_url", image_url: { url: "data:image/png;base64,BBBB" } }];

    expect(tracker.observe(frameA)).toBeNull();
    expect(tracker.observe(frameA)).toBeNull();
    expect(tracker.observe(frameA)?.kind).toBe("stall");

    tracker.reset();
    expect(tracker.observe(frameA)).toBeNull();
    expect(tracker.observe(frameB)).toBeNull();
    expect(tracker.observe(frameA)).toBeNull();
    expect(tracker.observe(frameB)?.kind).toBe("oscillation");
  });

  test("Agent emits visual_cycle advisory after 3 identical computer screenshots", async () => {
    const root = mkdtempSync(join(tmpdir(), "neko-visual-loop-"));
    try {
      const registry = new ToolRegistry(root, "auto", autoApprove);
      const staticFrame = [{ type: "image_url", image_url: { url: "data:image/png;base64,IDENTICAL_FRAME" } }];
      registry.computerHandler = () => staticFrame;
      const visualEvents: string[] = [];
      let turn = 0;
      const seenHistory: any[][] = [];
      const provider: Provider = {
        complete: async (messages) => {
          seenHistory.push(messages);
          turn++;
          if (turn <= 3) {
            return {
              content: null,
              tool_calls: [{ id: `gui-${turn}`, name: "computer", arguments: { action: "click", x: 100 + turn, y: 200 } }],
            };
          }
          return { content: "Switched strategy.", tool_calls: [] };
        },
      };
      const agent = new Agent({
        provider,
        tools: registry,
        onEvent: (kind, data) => {
          if (kind === "visual_cycle") visualEvents.push(String(data?.kind ?? ""));
        },
      });
      await agent.run("Click the confirm button");
      expect(visualEvents).toContain("stall");
      const lastReq = JSON.stringify(seenHistory.at(-1));
      expect(lastReq).toContain("[visual loop guard]");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
