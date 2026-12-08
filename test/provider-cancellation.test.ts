import { expect, test } from "bun:test";
import { NekoConfig } from "../src/adapters/config.ts";
import { OpenAICompatProvider } from "../src/adapters/providers.ts";
import { AnthropicProvider } from "../src/adapters/anthropic.ts";
import { ResponsesProvider } from "../src/adapters/responses-provider.ts";

for (const Adapter of [OpenAICompatProvider, AnthropicProvider, ResponsesProvider]) {
  test(`${Adapter.name} rejects pre-cancelled calls before credential resolution`, async () => {
    let calls = 0;
    const cfg = new NekoConfig({ base_url: "https://example.invalid/v1", model: "synthetic" }, null, {}, "");
    const provider = new Adapter(cfg, () => { calls++; throw new Error("credential lookup must not start"); });
    const controller = new AbortController(); controller.abort();
    await expect(provider.complete([], undefined, undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(0);
  });

  test(`${Adapter.name} cancellation stops waiting for a pending credential resolver`, async () => {
    const cfg = new NekoConfig({ base_url: "https://example.invalid/v1", model: "synthetic" }, null, {}, "");
    let release!: (value: string) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const key = new Promise<string>((resolve) => { release = resolve; });
    let headers = 0;
    const provider = new Adapter(cfg, () => { started(); return key; }, () => { headers++; throw new Error("headers must not start"); });
    const controller = new AbortController();
    const outcome = provider.complete([], undefined, undefined, controller.signal).then(() => null, (error) => error);
    await ready; controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([outcome, new Promise<string>((resolve) => { timer = setTimeout(() => resolve("still waiting"), 250); })]);
      expect(result).toMatchObject({ name: "AbortError" });
      expect(headers).toBe(0);
    } finally { if (timer) clearTimeout(timer); release("synthetic-key"); await outcome; }
  });
}

for (const status of [400, 429]) {
  test(`Chat Completions settles even when the HTTP ${status} response body never ends`, async () => {
    const config = new NekoConfig({
      base_url: "http://localhost:9/v1", model: "synthetic", timeout_seconds: 0.05,
      offline_retry_seconds: 60, max_retries: 1, retry_base_delay_seconds: 0.001,
    }, null, {}, "");
    const provider = new OpenAICompatProvider(config);
    const originalFetch = globalThis.fetch;
    let calls = 0;
    let close!: () => void;
    let done = false;
    let cancelled = false;
    // SAFETY: test-owned fetch fixture accepts Fetch inputs and only returns Response objects.
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (++calls > 1) return Response.json({ choices: [{ message: { content: "recovered" } }] });
      const body = new ReadableStream<Uint8Array>({
        cancel() { done = true; cancelled = true; },
        start(controller) {
          close = () => { if (!done) { done = true; controller.close(); } };
          init?.signal?.addEventListener("abort", () => {
            if (!done) { done = true; controller.error(init.signal?.reason); }
          }, { once: true });
          controller.enqueue(new TextEncoder().encode('{"error":'));
        },
      });
      return new Response(body, { status, headers: { "retry-after": "0" } });
    }) as typeof fetch;
    const result = provider.complete([]).then(
      (response) => response.content,
      (error: Error) => error.message,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([result, new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve("request never settled"), 500);
      })]);
      expect(outcome).toBe(status === 429 ? "recovered" : "HTTP 400");
      expect(calls).toBe(status === 429 ? 2 : 1);
      if (status === 429) expect(cancelled).toBe(true);
    } finally {
      if (timer) clearTimeout(timer);
      close?.();
      await result;
      globalThis.fetch = originalFetch;
    }
  });
}

test("Chat Completions does not classify an idle response before headers as a lost connection", async () => {
  const provider = new OpenAICompatProvider(new NekoConfig({
    base_url: "http://localhost:9/v1", model: "synthetic", timeout_seconds: 0.05,
    offline_retry_seconds: 60, max_retries: 1, retry_base_delay_seconds: 0.001,
  }, null, {}, ""));
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const reasons: (string | undefined)[] = [];
  // SAFETY: test-owned fetch fixture returns a cancellable Promise<Response> for Fetch inputs.
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    calls++;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }) as typeof fetch;
  const user = new AbortController();
  const timer = setTimeout(() => user.abort(), 500);
  try {
    await expect(provider.complete([], undefined, undefined, user.signal, {
      onAttempt: (event) => { if (event.type === "retry_scheduled") reasons.push(event.reason); },
    })).rejects.toMatchObject({ code: "stream_timeout" });
    expect(reasons).toEqual(["stream_timeout"]);
    expect(calls).toBe(2);
  } finally {
    clearTimeout(timer);
    globalThis.fetch = originalFetch;
  }
});
