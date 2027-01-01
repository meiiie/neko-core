# Neko Core roadmap

## Current status (2027-01-01) - v2.3.0 prepared; v2.2.1 published

Neko Core is a production terminal agent with a stable public CLI, embeddable core, and ACP v1 server.
The current 1.x platform includes:

- a provider-agnostic streaming agent loop with bounded recovery and evidence-based completion;
- durable sessions, atomic checkpoints, crash recovery, rewind, handoff, and ACP load/resume;
- one governed tool boundary for local tools, MCP, browser, Office, computer use, and sidecars;
- config-first API and subscription routes with isolated credentials and live model catalogs;
- a fullscreen Ink UI with hardware scrolling, mouse interaction, image paste, alerts, and clean lifecycle;
- embedded global skills, governable memory/workflows/playbook, and optional support packs;
- five standalone release targets with SHA-256 sidecars and verified exact-version rollback;
- stable Bun 1.4.0 as the compiled runtime, including the Windows stdin engine required by the input probe.
- launch-authorized ACP host profiles for embedding products, beginning with NekoCut's exclusive six-tool
  MCP-over-ACP surface.
- optional session-scoped ACP Computer capability negotiation for Wiii, with semantic stale-state and lease
  guards, bounded persistent-workstation awareness, and fast stable launcher discovery rather than
  coordinate-blind host control;
- separate Cline Account OAuth and API-key routes, plus config-first B.AI and TokenRouter gateways.
- direct host Bash as the zero-flag default, with hidden Windows child consoles, exact runtime/toolchain context,
  background process support, and Computer Use reserved for visible GUI interaction;
- an explicit provider-agnostic completion contract and independent read-only validator for closed-loop work.
- resumable, disk-streamed release downloads plus compressed transfer artifacts, with final binary digest and
  embedded-version verification before atomic activation.

**Branch:** `main`. **Current release:** [v2.2.1](https://github.com/meiiie/neko-core/releases/tag/v2.2.1); v2.3.0 is prepared, not yet published.
Publication verified for prior baseline: latest points to v2.2.1, with all 17 release assets.

The v2.3.0 release brings SkyCUA-inspired (`arXiv:2612.48821`) dual-speed
**Fast–Slow collaboration** to **Neko Live**: a pure `src/core/live-dual-route.ts`
controller that runs routine steps on the Fast effort tier and escalates for at
most one bounded Slow intervention step (inheriting the user's saved `/effort`
ceiling such as `max` or `high`) on canonical action loops, verified A-B-A-B
oscillations, no-progress stalls, `outcome_unknown` recovery, or uncertain
`verify_finish` completions (with duplicate-replay protection), paired with
Slow-authored single-line sanitized `plan` handoff (anti-echo TTL=3, secret
redaction), explicit `infeasible` refusals, compact redacted episode ledgers,
and Slow-only privacy-masked `512px` rolling visual history thumbnails. See
[candidate record](RELEASE-2.3.0.md).

The v2.2.1 patch upgrades **Neko Live** with non-hijacking Windows 11 cursor
input modeled on Skydive/Freefall principles: Tier 1 semantic UIA routing for
`click_ref` (`invoke`/`toggle`) and `scroll` (`ScrollPattern`) with zero cursor
movement and zero focus stealing, Tier 2/3 tagged `ClickPreservingCursor` and
`ScrollPreservingCursor` (`NEKO_EVENT_TAG = 0x4E454B4F`) with occluded-window
protection and exact `(dx=0, dy=0)` cursor restoration (yielding immediately on
user motion), and crisp `24px` instant Drive takeover plus remote-desktop
override in `live-guide.ps1`. See [candidate record](RELEASE-2.2.1.md).

The v2.2.0 release upgrades **Neko Live** (`neko live` and `/live`) with
Freefall-grade desktop precision and speed: opt-in structured JSON UIA geometry
and exact `runtimeId` targeting in `resident-uia.ps1` (eliminating fabricated
highlight boxes and wildcard semantic fallbacks), crisp 1280px JPEG capture with
verified Z.AI `glm-5.4` native vision auto-detection, zero-LLM bilingual
Vietnamese/English instant commands (`src/core/live-instant.ts`), 5-verdict
post-action read-back verification (`src/core/live-readback.ts`) blocking
premature completion across all paths, process-bound Private App UIA-only
isolation (`--private <app>`, `/live private <app>`, HUD `Pin`), monotonic step
timing telemetry, and a compact 580px Skydive-style floating HUD clamped to the
active monitor `WorkingArea`. See [candidate record](RELEASE-2.2.0.md).

The v2.1.0 release adds **Neko Live** (`neko live` and `/live`), a floating
desktop companion built around two capture-excluded Windows 11 native surfaces
(Win32/WinForms GDI+ Companion HUD + separate click-through Guide/Cursor overlay), a
streaming line-by-line DSL with frame-bound `@N` UIA references and a
single-mutation observation barrier, a deterministic 5-outcome `LiveSafetyGate`
(`allow | ask | deny | observe | takeover`), architectural Double-Esc and
Drive takeover cancellation, and optional recognition-only Vietnamese/English
voice input via `BrowserVoiceSession` or Windows `Win+H` dictation. See
[candidate record](RELEASE-2.1.0.md).

The v2.0.1 patch hardens the Windows desktop GUI helpers (`resident-uia.ps1`,
`uia.ps1`, `screenshot.ps1`, `overlay.ps1`) by fixing `Rect.Empty` (`Infinity`)
crashes on WinUI 3 apps such as Windows 11 Notepad, surfacing readable editor
text while redacting `IsPassword` fields, adding CRLF/clear-retry handling to
`setvalue`, blacking out visible password-manager windows during desktop
screenshots, and adding a global Double-Esc kill switch plus consistent
foreground overlay presence. See [candidate record](RELEASE-2.0.1.md).

The v2.0.0 release introduces five zero-dependency harness architecture pillars
(pre-commit mutation guard with script tainting and same-batch abort, atomic
SQLite WAL effect journal and HTTP/PRG/confirm/SMTP outcome classifiers,
dual-layer provider pacer with phantom-slot accounting and unified Retry-After,
structure-aware observation projection with SQLite FTS5 task-scoped evidence
recall, and visual stall/oscillation cycle detection with bilingual artifact
polarity extraction), alongside all merged `main` capabilities since v1.9.6
(`#117`..`#126`), while maintaining full 1.x CLI, session, ACP v1, and SDK
compatibility. See [candidate record](RELEASE-2.0.0.md).

The v1.9.6 release removes the redundant verification turn after successful
native file edits, preserves credentials during provider profile migration and
isolates user credentials from trusted project endpoint overrides.
See [candidate record](RELEASE-1.9.6.md).

The v1.9.5 release fixes ACP task writer lock cleanup on clean signal shutdown
and drops the hidden current-fact verification turn from tool-free answers.
See [candidate record](RELEASE-1.9.5.md).

The v1.9.4 release skips unnecessary pre-finish verification on tool-free
turns, recovers abandoned cross-PID-namespace session leases and fixes ACP
titles and post-turn Dream notices. See [candidate record](RELEASE-1.9.4.md).

The v1.9.3 release adds a bounded living-memory episode index and task-scope protections.
Model-level recall improvements are not yet established. See [research review](../research/living-memory-review-2026-11-12.md).

This release adds dedicated managed Chrome and explicit consent-based personal
Chrome setup, plus automatic session-scoped Dream consolidation after eligible
successful turns. Automatic Dream can make one extra provider request and apply
a validated note; manual/off modes remain available. Personal Chrome consent
has not been tested end-to-end. No scheduler or measured quality improvement is
claimed. See [dreaming](DREAMING.md), [browser](WEB.md) and
[release record](RELEASE-1.9.1.md).

Experimental structured context is explicitly opt-in with `--context-memory` in
TUI/CLI/ACP; display history is independent of the compacted model context. Existing
schema 2 sessions, provider configuration and authority defaults remain compatible.
Publication follows cross-platform PR/main CI and complete release-asset verification.
freer-auto product default (permission mode `auto`), TUI honesty polish, and honored
`--max-steps` for `neko run` / `neko bench gui`. See [CHANGELOG](../../CHANGELOG.md) and
the [release record](WORKLOG.md).
The 1.0 compatibility contract remains the long-term stable baseline. v1.5.0 makes host Bash the normal
no-flag shell route while preserving explicit fail-closed sandboxing. v1.5.1 changes only release transport:
resumable checkpoints and compressed assets;
it does not change providers, tools, authority, ACP, sessions, or the completion controller.
Provider protocols, ACP hosts, and durable sessions remain compatible. The complete pre-1.0 history remains in
[CHANGELOG.md](../../CHANGELOG.md) and
[WORKLOG.md](WORKLOG.md).

## Compatibility policy

v1.6.0 includes profile endpoint ownership repair, home-directory
ChatGPT transport startup, metadata-driven account catalogs and routing (including
GPT-6 Astra), and reviewed private feedback email delivery with optional session logs.
See [incident analysis](../research/provider-incidents-2026-09-07.md) and
[feedback privacy](FEEDBACK.md). These are not included in v1.5.1;
the dedicated Cloudflare feedback backend is deployed and accepted two synthetic
emails, including a 500,512-byte report and duplicate-receipt checks. Gmail Inbox
placement is not independently confirmed. Follow [RELEASE.md](RELEASE.md) for the
full local gate, cross-platform CI and complete release-asset verification; a
successful targeted check or a bumped version alone is not publication evidence.

The 1.x CLI, configuration, durable-data, SDK, ACP, authority, and delivery commitments are defined in the
canonical [stability and support policy](STABILITY.md). Roadmap work may extend those contracts, but it may not
silently narrow them.

## Active priorities

### Current work and resume point

- Shipped in v1.6.2 (2026-09-09): portable cost/performance improvements from Anthropic's guidance:
  stable/session/turn cache boundaries, remembered explicit-cache rejection, evidence-driven
  prompt cleanup, bounded unverified completion and private local `/cost` diagnostics. No
  effort downgrade, paid prewarming, new dependency or ProgramBench execution. Deterministic
  tests establish behavior; live model-quality/cost lift is not yet measured. See
  [efficiency contract](EFFICIENCY.md) and [work log](WORKLOG.md).
- Shipped in v1.6.1 (2026-09-09): install the complete official Codex App Server
  package, including Code Mode host/resources; reject incomplete legacy packs and
  verify a local dynamic-tool round trip before activation. Simplify `/feedback`
  to two screens with conversation off by default and safe support diagnostics.
  Repair existing managed packs automatically before requests, with cancellable
  preparation and retained drafts. First-time setup remains opt-in. Publication,
  download integrity, website and feedback-service deployment are verified.
  The owner requested focused tests instead of repeating the full suite for this patch.
  See [current work log](WORKLOG.md) and [feedback contract](FEEDBACK.md).
- Repository instruction/documentation refresh for GPT-6 Astra, reviewed 2026-09-07.
  Shared instructions are in [AGENTS.md](../../AGENTS.md); model-specific rationale and
  official sources are in [the dated review](../research/codex-astra-instructions-2026-09-07.md).
- The instruction refresh itself does not change runtime behavior. The separately
  tested provider fixes and private-feedback feature ship together in v1.6.0.
- ProgramBench remains paused until explicit owner resumption. Frozen R6 is incomplete:
  10 terminal results, two interrupted cells, six pending cells. Full details and claim
  limits are in [EVALUATION.md](EVALUATION.md). Preserve its source and records; any new
  comparison must pass provenance checks before work starts.

### Reliability

- Continue field-soak monitoring for startup, provider streaming, sandbox teardown, updater locks, and
  long-running turns. A new incident class blocks baseline promotion.
- Keep unknown tool outcomes non-replayable and make recovery explanations more actionable.
- Reduce flaky test infrastructure without deleting distinct safety or lifecycle contracts.

### Performance

- Measure cold start, first frame, first token, input latency, and long-transcript rendering separately.
- Optimize only behind repeatable before/after evidence; never trade away context, verification, or safety for
  a startup benchmark.
- Keep expensive support components lazy and outside the base binary when they are not part of every session.

### Harness quality

- ProgramBench is paused by owner direction. Publishing a version does not automatically resume it;
  preserve immutable runs and wait for explicit resumption. It is not an ordinary verification step.
- When resumed, execute the falsifiable completion-system objective in [HARNESS-GOAL.md](HARNESS-GOAL.md). Keep
  one canonical evidence ledger in [EVALUATION.md](EVALUATION.md); do not grow a second speculative backlog or
  tune from hidden-test failures.
- Improve tool selection, context relevance, and completion verification on unsaturated public eval tiers.
- Evaluate the provider-agnostic pre-work completion contract and independent read-only validator with the
  fixed call-budget-matched multi-trial benchmark before making it the default outside explicit closed loops.
- Use the multi-profile completion campaign beyond the saturated `layered-bug` fixture: multiple hard/frontier
  tasks, at least three provider replicates, actual sampling seeds only where the provider exposes them, and an
  official unsaturated external tier before any general lift claim.
- After the pause, complete a newly frozen `fx`/`srgn`/`figlet` ProgramBench matrix with three provider replicates
  for both `single` and `contract`. The content-addressed campaign must have no infrastructure-invalid cells before
  its exact paired decision rule can support controller lift; the current `fx` pilot results remain diagnostics only.
- Prefer deterministic preprocessing and targeted test-surfacing over larger prompts.
- Admit self-improvement changes only when a frozen benchmark or direct regression demonstrates lift.

### Clients and ecosystem

- Maintain durable ACP interoperability with Zed, JetBrains, Wiii, and other clients.
- Publish the Browser Bridge through its supported store path while retaining the auditable unpacked bundle.
- Keep the Apache-licensed SDK boundary small, stable, and independent of the AGPL application shell.

## Non-goals

- No private OAuth impersonation, token import from another CLI, or agent-inside-agent tool bypass.
- No unbounded autonomous loop, silent destructive host access, or auto-retry of unknown mutations.
- No framework rewrite for size or novelty alone; TypeScript + Bun + Ink remains the 1.x platform.
- No copied proprietary implementation. External products may inform behavior only through clean-room study.

## How roadmap work ships

Every item must name the user-visible outcome and its evidence. Use the scoped checks in
[TESTING.md](TESTING.md); release candidates require the full gate. Release rules are in
[RELEASE.md](RELEASE.md); architecture constraints are in [ARCHITECTURE.md](ARCHITECTURE.md).
