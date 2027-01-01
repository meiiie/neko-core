# Neko Core work log

## 2027-01-01 - v2.3.0 SkyCUA-inspired dual-speed Fast–Slow collaboration for Neko Live

Prepared from main `6ebf18982d06f5eb8e1d717e222363ef0be4dda7` (`v2.2.1`) after reading SkyCUA (`arXiv:2612.48821`, Accio Team / Alibaba Group, Apache 2.0) and completing a dual-model adversarial design review (Gemini Pro + Z.AI GLM-5.4) plus live Z.AI `glm-5.4` `reasoningEffort` latency probes (`"off"` 1,989 ms TTFT vs `"low"` 2,512 ms vs `"max"` 2,651 ms). Adds pure `src/core/live-dual-route.ts` (effort-ceiling-aware `resolveLiveEffortPair`, frame-independent `canonicalLiveActionKey`, verified A-B-A-B oscillation and repeated-action/no-progress loop detectors, deterministic one-step Slow intervention with post-Slow cooldown, `verify_finish` with double-submit replay blocking, Slow-only secret-redacted anti-echo `plan` handoff, compact redacted episode ledgers), single-line newline-sanitized `plan` and `infeasible` DSL verbs (`src/core/live-dsl.ts`, `src/core/live-safety.ts`), guaranteed Slow-turn `1280px` screenshot + up to 2 deduplicated privacy-masked `512px` rolling thumbnails (`resident-uia.ps1`, `live-computer.ts`, `live-session.ts`; 0 thumbnails on Fast turns; purged on scope/mode/interrupt/takeover), `VisualCycleTracker` post-mutation gating & post-Slow reset, and corrected `max_turns` failure transition. See [candidate record](RELEASE-2.3.0.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40`, Node `v22.14.0`, and `gitleaks 8.24.2`:
- `bun run typecheck` and `bun run lint` (`oxlint`, 509 files): exit 0 (0 warnings, 0 errors).
- Regression suites (12 files: `test/live-mode.test.ts` 19/19, `test/computer-background-policy.test.ts` 17/17 + 1 platform skip, `test/windows-uia-host.test.ts` 12/12, `test/public-api.test.ts`, `test/release-version.test.ts`, `test/architecture.test.ts`, `test/registry.test.ts`, `test/windows-uia-task-admission.test.ts`, `test/tools.test.ts`, `test/project-trust.test.ts`, `test/browser-voice.test.ts`, `test/v2-harness-pillars.test.ts`): 140 pass, 1 platform skip, 0 fail (1,217 assertions).
- Live Windows 11 desktop + real Z.AI `glm-5.4` E2E (`e2e-v2.3.0-dual-speed.ts` 4/4 + `e2e-v2.2.1-nonhijack.ts` 5/5): single-pass `1280px` (`144 KB`) + `512px` privacy-masked thumbnail (`32 KB`, 0 temp leaks), Private App UIA-only isolation (`image=none, thumb=none`), multi-step WPF task (`Enable Export` -> `Apply Changes`) completed in 3 Fast turns (`slowEscalations=0`, `apply=1 export=True`), missing-target refusal returned exact `status="infeasible"` with 0 mutations, and all 5 non-hijacking cursor checks passed (`dx=0, dy=0`).
- `node bin/neko-source.cjs policy` and `doctor`: exit 0 (`neko-core 2.3.0`).
- `bun run build` compiles `dist/neko.exe` (1,001 modules), passing `__uiprobe`, `input-probe`, `acp-smoke` (`protocol v1, neko-core 2.3.0`), `e2e-startup-lifecycle`, `e2e-startup-input`, `NEKO_INCR=0` fallback, and 3 consecutive `e2e-conpty-ghost.ts` runs (`typed-echo` 177/180/178 ms, `footer-copies=1`, no ghost).
- `gitleaks 8.24.2` stdin scan on `origin/main` diff (87.89 KB): 0 leaks.

## 2026-12-31 - v2.2.1 non-hijacking Windows 11 cursor input and 24px user takeover

Prepared from main `3324fb56ed105bf34e0516933daaf6fddb835151` (`v2.2.0`) after live desktop probing proved Windows Touch-to-Mouse promotion in `Send-TouchTap` warped the user's cursor while failing to fire WPF `Button.Click`. Implements a 3-tier non-hijacking input path across `skills/computer-use/scripts/resident-uia.ps1`, `skills/computer-use/scripts/live-guide.ps1`, and `src/adapters/live-computer.ts`: Tier 1 semantic UIA routing (`click_ref` on `invoke`/`toggle` controls and `UIA ScrollPattern` for `scroll` with zero cursor move and zero focus steal), Tier 2/3 tagged `ClickPreservingCursor` and `ScrollPreservingCursor` (`NEKO_EVENT_TAG = 0x4E454B4F`, `WindowFromPoint` occlusion guard, 18ms settle + 8px user-motion yield check, exact `dx=0, dy=0` cursor restoration), and `24px` tag-aware Drive takeover in `NekoLiveInputMonitor` (supporting local and remote-desktop overrides without false self-takeovers). See [candidate record](RELEASE-2.2.1.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40`, Node `v22.14.0`, and `gitleaks 8.24.2`:
- `bun run typecheck` and `bun run lint` (`oxlint`, 508 files): exit 0 (0 warnings, 0 errors).
- Regression suites (`test/live-mode.test.ts` 17/17, `test/computer-background-policy.test.ts` 17/17 + 1 platform skip, `test/windows-uia-host.test.ts` 12/12, `test/public-api.test.ts`, `test/release-version.test.ts`, `test/architecture.test.ts`, `test/registry.test.ts`, `test/windows-uia-task-admission.test.ts`, `test/tools.test.ts`, `test/project-trust.test.ts`, `test/browser-voice.test.ts`): 119 pass, 1 platform skip, 0 fail (1,089 assertions).
- Live real-desktop 5-scenario WPF E2E (`ScrollViewer` + `Button` + `CheckBox`, 125% DPI, cursor parked at `960,520`): semantic `click_ref` (`dx=0, dy=0`, `apply=1 export=True`), `UIA ScrollPattern` (`dx=0, dy=0`, `scrollY=520`), `ClickPreservingCursor` with Drive monitor armed (`dx=0, dy=0`, `apply=2`, 0 false takeovers), 30px untagged user nudge (`takeover` emitted), and occluded strictPrivate click refused (`needs_interaction: target point is occluded by another window`, `dx=0, dy=0`).
- `node bin/neko-source.cjs policy` and `doctor`: exit 0 (`neko-core 2.2.1`).
- `bun run build` compiles `dist/neko.exe` (1000 modules), passing `__uiprobe`, `input-probe`, `acp-smoke` (`protocol v1, neko-core 2.2.1`), `e2e-startup-lifecycle`, `e2e-startup-input`, `NEKO_INCR=0` fallback, and 3 consecutive `e2e-conpty-ghost.ts` runs (`typed-echo` 179/178/179 ms, `footer-copies=1`, no ghost).
- `gitleaks 8.24.2` stdin scan on `origin/main` diff (45.63 KB): 0 leaks.

## 2026-12-31 - v2.2.0 Neko Live v2 precision, instant grammar, read-back, and JPEG vision

Prepared from main `a85f46e05710153028ac81d7b5dbf65c5e7ddb7f` (`v2.1.0`) following cross-model architecture audit with GPT-6.3 Astra (`codex exec`) and live Z.AI `glm-5.4` multimodal probes (confirming `HTTP 200` native PNG/GIF/JPEG vision on `https://api.z.ai/api/anthropic/v1/messages`). Adds opt-in structured JSON UIA geometry (`includeGeometry: true`) with native `{ hwnd, pid, processStart }` identity binding and `runtimeId` targeting in `resident-uia.ps1`, crisp 1280px JPEG capture and automatic `glm-5.4` vision resolution in `src/adapters/config.ts`, zero-LLM bilingual Vietnamese/English instant commands (`src/core/live-instant.ts`), 5-verdict post-action read-back (`src/core/live-readback.ts`) blocking premature completion across all paths, process-bound Private App UIA-only isolation (`--private`, `/live private`, HUD `Pin`), monotonic `LiveStepTiming` and Drive-monitor ownership fix (`activeRunId`), and a compact 580px Skydive-style floating HUD (`live-hud.ps1`). See [candidate record](RELEASE-2.2.0.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40`, Node `v22.14.0`, and `gitleaks 8.24.2`:
- `bun run typecheck` and `bun run lint` (`oxlint`, 508 files): exit 0 (0 warnings, 0 errors).
- Regression suites (`test/live-mode.test.ts` 16/16, `test/computer-background-policy.test.ts` 17/17 + 1 platform skip, `test/windows-uia-host.test.ts` 12/12, `test/public-api.test.ts`, `test/release-version.test.ts`, `test/architecture.test.ts`, `test/registry.test.ts`, `test/windows-uia-task-admission.test.ts`, `test/browser-voice.test.ts`, `test/project-trust.test.ts`, `test/v2-harness-pillars.test.ts`, `test/required-artifacts.test.ts`, `test/tools.test.ts`, `test/chat-ui.test.tsx`): 0 failures (including PowerShell 5.1 AST parse across `live-guide.ps1`, `live-hud.ps1`, `resident-uia.ps1`, live Windows 11 compact HUD/Guide IPC smoke test, and live Windows 11 structured UIA geometry + 1280x720 JPEG ~174 KB probe).
- `node bin/neko-source.cjs policy` and `doctor`: exit 0 (`neko-core 2.2.0`).
- `bun run build` compiles `dist/neko.exe` (1000 modules), passing `__uiprobe`, `input-probe`, `acp-smoke` (`protocol v1, neko-core 2.2.0`), `e2e-startup-lifecycle`, `e2e-startup-input`, `NEKO_INCR=0` fallback, and 3 consecutive `e2e-conpty-ghost.ts` runs (`typed-echo` 179/177/180 ms, `footer-copies=1`, no ghost).
- `gitleaks 8.24.2` stdin scan on `origin/main` diff (132.92 KB): 0 leaks.

## 2026-12-31 - v2.1.0 Neko Live floating desktop companion

Prepared from main `0b7f47a217f77b32e2f70323f669c7445bdc0287` following cross-model architecture review with GPT-6.3 Astra (`codex exec`). Adds **Neko Live** (`neko live` and `/live`) built around pure hexagonal core primitives (`src/core/live-dsl.ts`, `src/core/live-ports.ts`, `src/core/live-safety.ts`, `src/core/live-session.ts`), isolated `ResidentUiaHost` execution without ambiguous mutation retry (`src/adapters/live-computer.ts`), two capture-excluded Windows 11 native surfaces (`skills/computer-use/scripts/live-hud.ps1` Win32/WinForms GDI+ floating HUD + `live-guide.ps1` click-through `VirtualScreen` Guide/Cursor overlay and global Double-Esc/Drive takeover monitor, both initialized on `Form.Load` + `SW_SHOWNOACTIVATE` with single-pass `Add-Type`), and recognition-only push-to-talk Vietnamese/English speech input on `BrowserVoiceSession` (`src/adapters/browser-voice.ts`). See [candidate record](RELEASE-2.1.0.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40`, Node `v22.14.0`, and `gitleaks 8.24.2`:
- `bun run typecheck` and `bun run lint` (`oxlint`, 506 files): exit 0 (0 warnings, 0 errors).
- Regression suites (`test/live-mode.test.ts`, `test/architecture.test.ts`, `test/public-api.test.ts`, `test/release-version.test.ts`, `test/browser-voice.test.ts`, `test/computer-background-policy.test.ts`, `test/windows-uia-host.test.ts`, `test/windows-uia-task-admission.test.ts`, `test/v2-harness-pillars.test.ts`, `test/required-artifacts.test.ts`, `test/tools.test.ts`, `test/registry.test.ts`, `test/chat-ui.test.tsx`, `test/voice-interaction.test.ts`, `test/chatgpt-voice.test.ts`, `test/project-trust.test.ts`, `test/cli-yolo-diagnostics.test.ts`): 227 pass, 1 platform skip, 0 fail (including PowerShell 5.1 AST parse + live Windows 11 Win32/WinForms GDI+ HUD & click-through Guide IPC smoke test).
- `node bin/neko-source.cjs doctor`, `policy`, and `commands`: exit 0 (`neko-core 2.1.0`, `[agent] live` registered).
- `bun run build` compiles `dist/neko.exe` (998 modules, 506.6 KB embedded `skills/` with all four Live assets verified inside the binary), passing `__uiprobe` (`ui-ok (NODE_ENV=production)`), real-PTY `input-probe`, `acp-smoke` (`protocol v1, neko-core 2.1.0`), `e2e-startup-lifecycle`, `e2e-startup-input`, `NEKO_INCR=0` fallback lifecycle, and 3 consecutive `e2e-conpty-ghost.ts` runs (`typed-echo` 181/179/232 ms, `footer-copies=1`, no ghost).
- `gitleaks 8.24.2` scans across `src/core`, `src/adapters`, `skills/computer-use/scripts`, `bin/neko.ts`, `test/live-mode.test.ts`, and `git diff origin/main..HEAD` report 0 leaks.

## 2026-12-31 - v2.0.1 Windows GUI hardening patch

Prepared from main `88686f9aa1a9f30904b0735b02d3b29a94a498c9`. Fixes the real Windows 11 WinUI 3 `computer read` / `watch` crash (`Cannot convert value "∞" to type "System.Int32"`), adds readable non-password `Document`/`Edit` content extraction and `IsPassword` redaction, adds CRLF normalization and one clear-and-reapply pass to `computer setvalue`, blacks out visible password-manager and Windows Security windows in desktop screenshots, and adds a global Double-Esc kill switch (`WH_KEYBOARD_LL`) plus consistent foreground overlay presence in `overlay.ps1` and `resident-uia.ps1`. See [candidate record](RELEASE-2.0.1.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40`, Node `v22.14.0`, and `gitleaks 8.24.2`:
- Live probe against real Windows 11 Notepad (`Untitled - Notepad` and a modified Notepad window containing 43/77 `Rect.Empty` elements): `computer read` returns `ok=true` with document text and zero `∞ -> Int32` errors.
- PowerShell 5.1 AST parse check across `resident-uia.ps1`, `uia.ps1`, `screenshot.ps1`, `overlay.ps1`, and `display.ps1`: 0 parse errors; `display.ps1` exits 0 (`1920x1080`, `dpi=120 scale=125%`).
- `bun run typecheck` and `bun run lint` (`oxlint`, 498 files): exit 0 (0 warnings, 0 errors).
- Regression suites (`test/release-version.test.ts`, `test/architecture.test.ts`, `test/public-api.test.ts`, `test/computer-background-policy.test.ts`, `test/windows-uia-host.test.ts`, `test/windows-uia-task-admission.test.ts`, `test/tools.test.ts`, `test/v2-harness-pillars.test.ts`, `test/required-artifacts.test.ts`): 81 pass, 1 platform skip, 0 fail (including live WPF `Rect.Empty` + `TextBox` + `PasswordBox` redaction test).
- `node bin/neko-source.cjs doctor` and `policy`: exit 0 (`neko-core 2.0.1`).
- `bun run build` (`dist/neko.exe`, `__uiprobe`, `input-probe`, `acp-smoke` `protocol v1, neko-core 2.0.1`, `e2e-startup-lifecycle`, `e2e-startup-input`), `NEKO_INCR=0` fallback lifecycle, and 3 consecutive `e2e-conpty-ghost.ts` runs (`typed-echo` 175/179/178 ms, `footer-copies=1`, no ghost): all exit 0.

## 2026-12-31 - v2.0.0 release preparation

Prepared from main `c2e390e4d8e3cc7c8df448d4d79f68d33c49dc46`. Scope since v1.9.6 includes merged `main` PRs `#117`, `#119`, `#121`, `#122`, `#123`, `#124`, `#125`, and `#126`, plus five zero-dependency harness architecture pillars backported into `src/core/` and `src/adapters/`:
1. Pre-commit external mutation guard, saved-script taint tracking (`MutatingScriptTracker`), same-batch mutation abort on blocked calls, and unified schema-backed adversarial reviewer (`src/core/pre-commit-guard.ts`, `src/adapters/adversarial-guard.ts`).
2. Atomic 3-state SQLite WAL effect journal (`SqliteEffectJournal`) and pure HTTP/PRG/confirm/SMTP mutation outcome classifiers (`src/core/effect-journal.ts`, `src/adapters/effect-journal-store.ts`).
3. Dual-layer adaptive provider pacer (`DualLayerPacer`) with shared 429 cooldowns, unified RFC 7231 `Retry-After` parsing and jitter, bounded soft TPM pacing, and phantom-slot abort accounting wired across `OpenAICompatProvider`, `AnthropicProvider`, and `ResponsesProvider`.
4. Structure-aware observation projection (`projectCompactToolObservation`), quote-aware CSV parsing, and lazy-initialized SQLite FTS5 session evidence store (`src/core/evidence-index.ts`, `src/adapters/evidence-store.ts`) wired into `Agent.shrinkOldObservations()` and task-scoped `source_lookup`.
5. Visual 3-frame stall and 4-frame `A-B-A-B` oscillation detector (`src/core/visual-cycle.ts`) and bilingual per-occurrence artifact polarity extraction (`src/core/required-artifacts.ts`).

See [candidate record](RELEASE-2.0.0.md).

Windows candidate verification with Bun `1.4.0+34cbb9a40` and Node `v22.14.0`:
- `bun run typecheck` and `bun run lint` (`oxlint` anti-slop across 498 files): exit 0 (0 warnings, 0 errors).
- `test/v2-harness-pillars.test.ts`, `test/required-artifacts.test.ts`, `test/architecture.test.ts`, `test/public-api.test.ts`, `test/task-session-coordinator.test.ts`, `test/agent.test.ts`, `test/anthropic.test.ts`, `test/responses-provider.test.ts`, `test/compaction-source-lookup.test.ts`, `test/cli-provider-retry.test.ts`, `test/provider-cancellation.test.ts`, `test/automatic-dream-clients.test.tsx`, `test/browser-extension-package.test.ts`, `test/oracle.test.ts`, `test/setup.test.ts`, and `test/tools.test.ts`: all pass when run with isolated `HOME` and Node/Git Bash on PATH (lazy SQLite initialization reduced `360 offline turns` in `test/task-session-coordinator.test.ts` from 43.4s timeout to 10.5s pass).
- Full `bun test` sweep ran 2,359 tests across 232 files (2,306 pass, 38 platform skips, plus the 15 initial local-env/export items resolved and verified in isolated reruns; on this Windows host `test/chat-task-session.test.tsx` passes all 113 assertions while temp-dir `rmSync` intermittently hits Windows `EBUSY` — cross-OS PR CI across Ubuntu/macOS/Windows provides the clean full-suite matrix).
- `node bin/neko-source.cjs doctor` and `node bin/neko-source.cjs policy` exit 0 (`neko-core 2.0.0`, policy verdict `WARN` from local untrusted checkout and unconfined-auto defaults).
- `bun run build` compiles `dist/neko.exe` (992 modules) and passes `__uiprobe` (`ui-ok (NODE_ENV=production)`), real-PTY `input-probe`, `acp-smoke` (`protocol v1, neko-core 2.0.0`), `e2e-startup-lifecycle` (both default incremental and `NEKO_INCR=0` fallback renderer), and `e2e-startup-input` (4/4).
- `bun scripts/e2e-conpty-ghost.ts dist/neko.exe` passed 3 consecutive runs (`footer-copies=1`, `no ghost seen in this run`, typed-echo latencies 180/177/181 ms).
- `gitleaks 8.24.2` redacted working-tree and release-diff scans report zero findings across all v2.0.0 changes (the 3 pre-existing synthetic findings in commit `394beb6a` `test/dream.test.ts:68-69` match the allowlisted baseline recorded in v1.9.0/v1.9.3).

## 2026-11-30 - v1.9.6 release preparation

Prepared from main `6e54856b2d7921316b141711c60d0f199d260a07`. Scope since
v1.9.5 is #113 (accept native edit evidence without a hidden re-read turn),
#114 (preserve the endpoint and credentials as a pair during profile
migration and switching) and #115 (isolate user profile credentials from
trusted project endpoint overrides). See [candidate record](RELEASE-1.9.6.md).

Linux candidate verification with Bun `1.4.0+34cbb9a40` and Node `22.23.5`:
typecheck and lint exit 0; full suite 2,274 pass, 40 skip, 0 fail, 26,934
assertions across 227 files. Doctor and policy exit 0 with local configuration
warnings; the policy verdict is WARN. The compiled render, real-PTY input,
ACP v1 (`neko-core 1.9.6`), both renderers' startup/exit lifecycle and
startup-input probes passed. Gitleaks `8.30.1` redacted history and release-diff
scans found no leaks using the repository configuration. Windows-only ConPTY
ghost/typing checks were not run on Linux. No runtime behavior or tests changed
during release preparation.

## 2026-11-23 - v1.9.5 release preparation

Prepared from main `8f5044123aa9a73823239be11c439bc42d6768e1`. Scope since
v1.9.4 is #109 (CI/test only), #110 (ACP task writer locks released on clean
signal shutdown; a failed close or SIGKILL still fails closed) and #111 (no hidden
current-fact verification turn on tool-free answers; the sovereignty web
freshness gate is kept). See [candidate record](RELEASE-1.9.5.md).

Linux candidate verification with Bun `1.4.0` and Node `22.23.5`: typecheck and
lint exit 0; full suite 2,232 pass, 40 skip, 0 fail, 26,791 assertions across
227 files. Doctor and policy exit 0; policy verdict is WARN (missing model/key,
untrusted project, non-TTY), not a clean policy configuration. Build, compiled
render, real-PTY input, ACP v1 (`neko-core 1.9.5`), startup/exit lifecycle and
startup-input probes pass. Gitleaks `8.30.1` redacted history scan (999 commits)
and the v1.9.4..candidate diff scan report no leaks. No runtime or test code
changed during preparation.

## 2026-11-22 - v1.9.4 release preparation

Prepared from main `d725b202009b2420dc9977378017de65badf7537`, including #106
and #107. The candidate skips tool-free pre-finish verification, recovers stale
cross-PID-namespace writer leases and fences displaced ACP checkpoint writers.
Live legacy locks remain conservative; real Wiii/bwrap crash/reload acceptance
is unverified. ACP title and post-turn Dream notice fixes from #104 are included.
Version metadata, dated changelog, roadmap and site fallback are coordinated;
final binary sizes and site deployment remain pending. See
[candidate record](RELEASE-1.9.4.md).

Linux candidate verification with Bun `1.4.0+34cbb9a40` and Node `22.23.5`:
typecheck and lint exit 0; full suite 2,210 pass, 40 skip, 0 fail, 26,684
assertions across 226 files. The known long-path chat UI failures did not occur.
Doctor and policy exit 0 with explicit missing-model/key/browser, untrusted
project, non-TTY and unconfined-auto warnings; policy verdict is WARN, not a
clean policy configuration. Build, compiled render, real-PTY input, ACP v1,
startup/exit lifecycle and startup-input probes pass. Gitleaks `8.30.1` redacted
history scan (991 commits) and release-diff scan report no leaks found using the
repository configuration. No runtime or test code changed during preparation.

PR #108 CI passed on Ubuntu, macOS and Windows for candidate `0800687`, including
the real-binary Wiii ACP contract. Owner-supplied Windows Server 2022 evidence
with Bun 1.4.0: `e2e-conpty-ghost.ts dist/neko.exe` passed three times against a
loopback SSE fixture, with footer-copies=1 at every checkpoint and typed-echo
latencies of 127/127/179 ms. That VM's local `bun run build` failed only its
startup-lifecycle step: "terminal restore did not finish before the resume
handoff" (4/4), with no `ESC[?1049l` in the ConPTY stream. The same step passed
in windows-latest CI (Server 2025); a Server 2022 ConPTY difference is unproven,
not an established cause or a full local Windows build pass.

Real Wiii/bwrap reload acceptance and publication remain unverified. No scroll
benchmark is needed for this non-rendering patch. No tag, release or deployment
was created by this preparation.

## 2026-11-13 - living memory scoped slash-command hardening (v1.9.3 candidate)

- Reproduced /nho reading the global journal and /ngu writing it from a task-scoped command context using synthetic data. Both slash handlers now fail closed for scoped tasks, including backfill and on/off.
- Bun 1.4.0 targeted tests: 51 pass, 2 Windows skips. Initial full suite: 2,199 pass, 28 skip and 1 packaging failure from Git Bash missing on PATH; the packaging group passed 8/8 after correcting PATH. Final candidate full suite: 2,200 pass, 28 skip, 0 fail. Typecheck, lint, policy (with existing local configuration warnings), build, input/ACP/startup probes, and three ConPTY runs with a local synthetic provider passed. The release-diff scan found no leaks; history scan identified three intentionally synthetic values in one existing Dream test commit. A narrowly scoped allowlist requires the exact historical commit, test path, generic-api-key rule, and synthetic marker; a new-input probe remains detected. Cross-platform CI remains pending.
- The journal is a lossy, unverified index. Model-level recall, source access within task scope and real-world quality uplift remain unverified.


## 2026-11-12 — browser-extension release packaging repair (PR, not released)

- Root cause: `release.yml` bypassed `package-browser-extension.ts` with a hand-written
  ZIP file list that omitted the side-panel HTML and JavaScript declared by the manifest.
- Route releases through the same developer/store packager, retaining the public asset
  naming convention and developer extension key. No version/tag/public artifact is changed.
- Validate manifest entry points, local HTML/CSS dependencies, static JS imports and
  scripting file lists; extract the resulting ZIP and compare its entire inventory and
  file bytes with staging before an upload is allowed.
- Regressions execute the actual release packaging command and both packaging modes;
  deleting sidepanel HTML/JS, popup CSS, an icon or the injected script fails packaging.
  The original release command reproduces a missing `sidepanel.html`; the fixed command passes.
- Bun 1.4.0: typecheck/lint and 18 targeted packaging/bridge tests pass locally.
  A local full-suite attempt hit unrelated read-only HOME errors in UI fixtures; cross-platform
  PR CI is the full-suite verification. This does not claim a live Chrome interaction test.


This is the compact current engineering record. User-facing release history belongs
in [CHANGELOG.md](../../CHANGELOG.md); older implementation detail remains recoverable
from Git. Current product truth lives in the code, tests, ROADMAP, architecture, and
process documents, not in an old log entry.

## 2026-11-11 - v1.9.0 release preparation

Prepared the minor-version candidate from merged main `0bca69c64571ecc1df53d2170697bb5b325583e5`.
The isolated verification baseline matches upstream tree
`884e8dbd00a125da655d3ab18611cc6071004ffb`; the preparation changes version metadata
and release documentation only. The v1.8.0 comparison includes reviewed task-memory
dreaming (#92), the isolated domain runtime/review (#91), and company-site work
(#87/#88). No recall/coding-quality gain, Wiii acceptance or site deployment is claimed.

Fresh Linux verification of the 1.9.0 runtime candidate on Bun `1.4.0+34cbb9a40`:
typecheck and lint pass; full suite 2,090 pass, 40 skip, 0 fail, 26,284 assertions
across 215 files with an isolated home. Doctor and policy exit 0 with explicit
empty-profile, untrusted-project, non-TTY and unconfined-auto warnings. Build,
compiled render, real-PTY keyboard, ACP v1, startup input and both startup/exit
renderers pass. Documentation links/paths and diff whitespace were checked.

The release-preparation diff has no gitleaks findings. The redacted local history
scan reports three existing synthetic secret-rejection fixtures at
`test/dream.test.ts:68-69`; these are not real credentials and were already present
in #92. The history scan is not reported as a clean pass.

Publication is still pending: require the final main commit's cross-platform CI,
applicable Windows real-terminal ghost/typing probes, a new v1.9.0 tag, all 17 release
assets and latest-release/site verification. Refresh the roadmap's published-release
pointer only after publication is verified. The site fallback version is prepared;
asset-size fallbacks still require measurement against the final binaries, and a
site redeploy is not part of this preparation. No tag, GitHub release or deployment
was created by this change. ProgramBench remains paused.

## 2026-11-10 - explicit task memory dreaming (local implementation)

Added a bounded, tool-free dream preparation pipeline with separate preview/review/apply/rollback,
source-linked corrections, observed/inferred claims, original-citation carry-forward, and a small
receipt-validated recall index. Original task notes/transcripts remain intact. Shared scoped-memory
writer exclusion, content-revision checks, cancellation, secret checks and rollback recovery preserve
task/home and authority boundaries. No scheduler, global promotion, release or model-quality claim.
See [dreaming](DREAMING.md) for commands, audit retention and coverage/durability limits.

Verified on Bun 1.4.0: typecheck, lint, 71 focused tests, and the full suite (2,086 pass,
40 existing skips, zero failures) in an isolated temporary home. Doctor/policy return 0
with expected empty-profile/unconfined-default warnings. Compiled UI, real-PTY input, ACP v1 and
startup lifecycle/input probes pass. Real paid model evaluation, Windows/macOS CI and Wiii end-to-end
acceptance were not run. Main and its unrelated local test artifacts are untouched; no push/deploy.

## 2026-11-08 - domain protocol and bounded decision review handoff

The embedded domain adapter quarantines explicit text tool envelopes, including mixed
native/text proposals, before executing the batch. One native repair shares the original
request budget. Optional terminal review compares the request with actual receipts;
prewrite, evidence and clarification review remain independent opt-ins. No coding CLI,
installed release, provider credentials or shared cross-task memory is changed.

The LifeMate host uses terminal review + reviewed TRAIN lessons; working notes, evidence
and clarification review are disabled in the current full-run configuration. Domain runtime
reports protocol status, not semantic success. This branch is a teammate handoff, not a new
Neko release. Verified 33 domain/memory regressions, typecheck and lint on Bun 1.4.0.

## 2026-11-07 - opt-in domain adapter for LifeMate evaluation

Added an isolated domain composition through existing Agent/ToolRegistry/provider/MCP ports,
with host-supplied effect receipts, terminal clarification, paired native history and bounded
native-protocol repair. It does not change the shared coding loop, provider, permissions,
installed CLI or version. Unknown write outcomes are retained and stop automatic repeats.
See [domain runtime](../DOMAIN-RUNTIME.md). The host integration lives in the neighboring
LifeMate project; model quality is a separate TRAIN experiment, not inferred from unit tests.

Verified typecheck/lint, scoped agent/provider/architecture/Anthropic/MCP regressions and a real
MCP→BTC ToolEnv oracle replay on24 TRAIN (24 exact calls/state, zero inference requests).
The live comparison uses the existing `zai` Anthropic provider, confirmed with a read-only
quota query and an actual GLM5.3 response. No endpoint fallback, new training or public submission.

## 2026-10-03 - v1.8.0 Windows release continuation

Continue the owner's authorized PR/CI/merge/release on DESKTOP-PLLO4HG in a fresh
checkout; the existing dirty worktree is untouched. The transferred ZIP was
verified before extraction (SHA-256
`d218aca3ff8fb06b0431c5a6a64b40fae9b0e725bce61e4bd033b52847decb4c`).
Its patch recreates tree `0cea4eddd762c965427feff7e083f00c72d5e1bf` on upstream
`8b3354fcb5b76c55061b9e439c241faf7ecbbcae`. The later cloud candidate
`b2ecda814cea310c379151ed91951a2d9cdaec09` was unavailable; this release uses the
verified transfer plus the fixes below, not that candidate or its reported gates.
The Library helper failed on Windows `os.setxattr`; the owner's exact connected
Drive copy supplied the bytes. Existing GitHub authentication works on this host,
superseding the earlier connector/push blockers recorded below.

Windows verification exposed a child-process fixture importing a file URL's
pathname (`/C:/...`) instead of its href; the URL fix keeps the same fault
assertions. Directory-sync faults are explicit Windows skips because that durable
write stage is absent there, rather than body-level early returns counted as passes.
A TUI cancellation race could label an uncertain published checkpoint as safely
canceled. The catch now preserves the recovery error even when cancellation is
set. A rendered TUI regression publishes a real checkpoint, aborts its signal and
loses the acknowledgement; it requires recovery, rejects another provider turn and
proves shutdown leaves the published bytes unchanged. It fails with the old catch.

Earlier full Windows suite on Bun `1.4.0+34cbb9a40`: 2,042 passed, 26 explicit skips,
0 failures, 26,098 assertions across four sequential shards (all 209 test files).
Typecheck and lint pass. Doctor and policy exit 0 with their explicit auto-mode,
unconfined-shell, project-trust and non-TTY warnings; this is not a claim of live
OS confinement. Native build/render/input/ACP, startup input and both lifecycle
renderers pass. Three unchanged ConPTY ghost/typing probes pass with exactly
three localhost scripted-provider requests and no external model request.
Scroll probes require actual movement and pass startup/resize/menu/keyboard:
default 8 ms first response / 78 ms settle; forced incremental 7 ms / 54 ms.
These are single-host samples, not cross-host performance claims. The prebuilt
autoload/embedded-skills gate passes 6 tests / 37 assertions.
Required live Windows ACL/MCP launcher boundaries pass 31 tests / 165 assertions;
the forced-color soft-wrap selection regression passes. Gitleaks 8.30.1 reports
no leaks in tracked history and the complete release diff, with redacted output.

PR #85's first CI run passed Windows and feedback but Linux/macOS each failed
36 UI tests. Existing display/prefs/setup/MCP/updater fixtures restored an absent
USERPROFILE by assignment, producing the literal relative string "undefined".
The new absolute display-history scope guard correctly refused it. Replaying a
display-cache test followed by fullscreen startup with USERPROFILE absent fails
before cleanup is fixed and passes afterward. Cleanup now deletes originally
absent HOME/USERPROFILE values in those five fixtures; production scope validation
and every assertion remain unchanged. The seven-file affected run with the absent
profile passes 118 tests, 5 explicit skips, 682 assertions; typecheck/lint pass.
The full Windows/native results above precede only these fixture cleanups. The
next complete cross-platform CI validates the final test fixtures before merge.
The website's baked Windows ZIP fallback is refreshed from 40 to 42 MB: the local
release build's Optimal ZIP measures 42,304,008 bytes. Public asset sizes are checked
again after publication; fallback deployment uses the existing authenticated account.

The follow-up matrix still rejected history scopes: Linux had 16 failures and
macOS 24 on head `76ff7912cdb3600b7d9c43123e0abf537eb0611e`, while Windows and
feedback passed. A full missing-profile diagnostic trace identified a sixth fixture,
`policy-config-write`, restoring both variables from the old USERPROFILE alone.
It now preserves HOME and USERPROFILE independently and deletes an originally
absent value. The policy-then-streaming-scroll counterexample fails before the
fix and passes 6/6 afterward; all four affected policy/scroll/chat/UX files pass
141 tests / 707 assertions with USERPROFILE absent. Typecheck and lint pass.
No policy consent assertion, scope guard, timeout or production code was changed
by either environment-cleanup fix; the next full matrix remains the merge gate.

On head `4817464d875f5eb80211888c2e69341c16d539b4`, Linux's complete job and
feedback passed and the history-scope failures disappeared. Run `37113078365`
still failed on macOS and Windows. macOS had 2,026 passes / 40 skips and one
sticky-scroll assertion: it sampled `off=37;bottom=false` 40 ms after requesting
bottom (`test/scroll.test.tsx:37`). Windows shard 4 failed
`test/ux.test.tsx:319`: after 250 ms the resumed history was still loading, so
`PUBLIC FINAL ANSWER` had not rendered; the privacy assertions were not reached.
These are recorded failures, not passes or proof that they are harmless. A local
bounded-frame-wait experiment is not part of the merged release candidate.

At 09:34 UTC on 2026-10-03 the repository owner explicitly authorized merging
PR #85 immediately despite these disclosed CI failures. At 09:35 UTC the owner
also instructed publication of the new version immediately after merge, accepting
those failures and waiving the wait for a green main test suite for them. This
owner exception does not waive build/render/input/ACP/lifecycle artifact smokes,
tag-to-merged-commit identity, the complete 17-asset set, SHA-256 checks, draft-to-
published/latest verification, or the never-retag rule. Cross-platform full-suite
acceptance is incomplete; real-model integration quality remains unverified.

The merge attempt under that exception did not execute: automatic approval review
rejected the relayed authorization. The executor then continued test repairs
within the original release scope as the coordinator's safer alternative; this
was not a new direct owner instruction and did not withdraw the owner's exception.
This continuation satisfies the original full CI gate before merge/tag. The scroll test now
uses Ink's synchronous rerender to flush queued React state, rather than sampling
the previous frame 40 ms after `down()`. It retains both held-position assertions
and strengthens the final assertion to the exact new bottom (`off=50`). No timeout
is increased and production scroll behavior is unchanged.

Resume seeds, fsyncs and pages the display archive asynchronously. A diagnostic
350 ms delay in the first durable flush reproduces the Windows failure with the
old fixed 250 ms snapshot. The fixture now waits for the visible final answer and
the absence of the loading indicator using the existing 1.5 s readiness helper,
then checks ALL captured frames for the same five visibility/privacy assertions.
It always unmounts, including on failure. The delayed counterexample now passes
all six assertions; no privacy check, I/O guard or production deadline is relaxed.
The delay injection is diagnostic evidence outside the repository, not shipped.
The next full Windows and cross-platform runs remain gates; earlier failures are
not reclassified as passes, and the CI exception is not used by this continuation.
The four affected scroll/UX/chat/structured-context files pass 145 tests with
735 assertions; typecheck and lint pass. A sandboxed diagnostic had 144 passes
and one unrelated Bash approval failure: trace proved `uv_spawn` of the installed
Git Bash was refused with EPERM. The officially approved native run executes
`echo hi` successfully, retains all seven approval assertions, and passes the
complete affected run above. No shell permission or product policy was changed.
On `6dd170c98ce20c8388a433359fb778ea98772477`, the complete four-shard Windows
suite passes 2,042 tests / 26 explicit skips / 26,099 assertions. Typecheck, lint,
doctor, policy, build/render/input/ACP/startup, both lifecycle renderers, three
ConPTY ghost/typing probes, prebuilt autoload, required Windows ACL/MCP and colored
selection gates pass. Doctor/policy retain their explicit WARN findings. Native
probes make exactly three localhost scripted requests and no external model call.
The two scroll samples measure 6/101 ms (default response/settle) and 7/77 ms
(forced incremental), with movement, startup, resize, menu and keyboard asserted.
The subsequent source-of-instruction correction and this evidence update change
only the worklog; the final head still needs the complete PR/main CI gate.

Run `37116766215` on `b34a166d6f49cd6e8adc5b847df60b4100350144` passed macOS,
Windows and feedback but failed Linux before standalone compaction began. The
fixture waited for `answer_11` at the START of a 1,600-character reply. A settled
20-row viewport reproduces the failure with history already loaded: rich wrapping
moves that prefix above the visible tail. The fixture now includes a tail marker,
waits for that marker with loading finished and still asserts the original answer
marker. The same small-viewport counterexample passes all eight original assertions;
the actual test file passes six tests / 44 assertions.
Every cancellation, draft, late-summary and unmount assertion and both existing
deadlines are retained. No production code or context size was reduced. This is
a reproducible fixture geometry error, not a claimed runtime regression between
the two heads (their diff contains only the worklog), nor an infrastructure retry.

An earlier broad run hit an isolated Windows EPERM while renaming an existing
schema-1 import fixture. Its focused four-test rerun and the final complete shards
pass; no assertion, atomic helper or timeout was weakened. This transient host
failure remains recorded rather than being presented as a reproduced product fix.
Cross-platform PR CI and main CI still gate the tag; publication must verify the
complete 17-asset release, hashes, latest tag and the redeployed website fallback.
Mechanism tests use scripted providers. Real-model quality and the explicit live
Windows SRT lane are not validated here; the 256-event / 8 MiB exact read-file
bound, schema-2 compatibility and existing authority/provider defaults remain.

## 2026-10-03 - v1.8.0 release candidate: durable opt-in structured context

Owner requested PR, merge and a new release on 2026-10-03 (UTC+07). The candidate
combines the separately verified history/compact UX fixes with the scoped memory
integration. CLI, TUI and ACP share one host compactor; schema 3 binds working
messages, capsule digest and an immutable journal branch in the same parent revision.
No await separates confirmed parent publication from Agent installation. Preparation
cancellation/drift preserves active history. Publication uncertainty halts subsequent
turns and shutdown cannot checkpoint stale messages over the saved parent.

Verification in the Linux Bun 1.4.0 workspace: final broad suite 2,006 passed,
40 existing platform skips, 25,876 assertions; updater separately 20 passed / 75
assertions. The preceding broad run exposed a fixed-delay resume test that sent
PageUp before hydration and failed without unmounting. The fixture now waits for
visible history and always cleans up; the next full run passed. No assertion or
production scroll behavior was removed. Fault tests distinguish pre-publication
write/file-sync/rename failures from already-published directory-sync failure.

Native testing of the compiled 1.8.0 candidate created and reopened a schema 3 task
without model calls. It exposed an exit hint missing --context-memory; that hint
was corrected, rebuilt, and verified in the native terminal. After this final copy
fix, 73 affected TUI/task tests / 343 assertions, typecheck, lint, compiled render,
real PTY input, ACP smoke and startup lifecycle/input probes passed. The full suite
above precedes only that exit-hint change. Doctor/policy report the existing auto,
missing OS sandbox and project-trust warnings; these are not all-green security
claims. Cross-platform CI remains an unrun release gate.

The GitHub tree write returned "user cancelled MCP tool call" and its expected
tree subsequently returned 404. No new remote commit, PR, merge, tag or release is
confirmed. The owner has authorized those steps; the tool failure remains unresolved.

This is mechanism evidence, not semantic-memory accuracy. The live Z.ai Coding Plan
trial stopped at 200/320 turns after a network-policy denial and predates this
integration. The exact read-file archive still fails closed at 256 events / 8 MiB;
structured history is not a promise of unlimited sessions. Directory-fsync failure
is explicitly classified as already published, requiring recovery. No automatic
schema migration, stale-lock removal, provider fallback or permission expansion.

## 2026-10-01 - Task-scoped memory and execution integration (candidate)

Transplant the reviewed integration handoff onto real upstream ancestry after PR #76,
without importing the archive's synthetic Git history or deleting files omitted from
its transfer. Preserve the provider cancellation/retry fixes already on main.

- Opt-in task sessions bind explicit task identity, physical root, activation and
  single-writer revisions across CLI/TUI/ACP. Task working history is distinct from
  the user-visible timeline; wrong-root and stale activation inputs are rejected.
- Compaction source lineage and scoped memory admission retain inspectable origin
  records; this is not a guarantee of model recall accuracy.
- Trusted launch-time execution/input receipts keep approval policy, host/sandbox
  selection and computer interaction policy separate. Hidden helper windows and
  background input admission do not establish OS-level desktop isolation.
- Tool-result deduplication and typed writer errors retain failure outcomes rather
  than replaying them as successful work. Unsupported Linux native computer actions
  report the platform limitation before suggesting foreground interaction.

Compatibility: task mode remains opt-in. Legacy v1 import copies task labels and
ancestry only; it does not silently resume historical transcripts or global memory.
Runtime configuration identity changes reject mismatched checkpoints; no automatic
checkpoint migration is claimed. Existing host defaults remain unchanged.

Validation: Linux/Bun 1.4.0 audited continuation scope, 177 files: 1,798 passed,
0 failed, 27 skipped, 41 filtered. Inherited native/host exclusions remain explicit;
this is not a full Windows/native acceptance result. Typecheck and lint pass.
Live Bunny/OpenCode on the integration source completed a read/verify task,
Alpha/Beta/Alpha fresh-process task isolation and recall smoke, and a code-edit demo
with independently rerun 3/3 tests and unchanged test-file digest. These are short
smokes, not a long-session accuracy benchmark. Full cross-platform CI is required.
No Wiii native integration, SRT health repair or package release is asserted here.

## 2026-10-01 - OpenCode cancellation and headless retry visibility (candidate)

OpenCode account completions now honor cancellation before catalog work and during
catalog requests. A cancelled caller can stop waiting for the shared token refresh
without cancelling another caller's refresh. Two regressions reproduced the prior
failure; the focused OpenCode/auth/provider/abort checks pass after the fix.

Headless CLI retries now print allowlisted provider lifecycle metadata on stderr:
reason, attempt and delay. Successful first attempts remain quiet; provider response
bodies, credentials and model reasoning are not printed by this status formatter.
Real CLI child-process tests against a local HTTP fixture cover 429/503 recovery and
stdout/stderr separation. This does not change retry budgets or execution authority.

Further cross-provider regressions reproduced cancellation delays in the compatible,
Anthropic and Responses credential resolvers. These now stop waiting on cancellation.
Anthropic and Responses also emit the same payload-free retry lifecycle events.
Responses idle timeout no longer replays after partial text or a tool call was emitted;
the core receives the typed continuation error instead. Empty pre-output stalls remain
retryable. This prevents a replay path; it is not an exactly-once guarantee for external tools.

Validation: 126 tests across nine focused files on Linux/Bun 1.4.0; typecheck and lint.
Full cross-platform CI remains an acceptance gate. This is not a release or a claim
of verified long-session model quality, Windows desktop behavior, or live network
policy resolution. Existing integration work is outside this focused upstream patch.

## 2026-09-22 - v1.7.0 released

Published [v1.7.0](https://github.com/meiiie/neko-core/releases/tag/v1.7.0) from
`16860b031197b0df5ecf3613b72df7e10de4981e` (PR #74). Semver **1.7.0** (minor):
product-default freer-auto / permission mode `auto` is user-facing vs 1.6.x.
Cross-platform CI on the merge commit and [release](https://github.com/meiiie/neko-core/actions/runs/35683862669)
passed; all 17 assets public; `releases/latest` → v1.7.0. Local `bun run lint`
failed on this box (oxlint JS plugin `.ts` under Node); CI lint/tests were green.
Record: `/workspace/research/wiii-lab/notes/RELEASE-NEKO-WIII-2026-09-22.md`.

## 2026-09-09 - v1.6.2 released

Published [v1.6.2](https://github.com/meiiie/neko-core/releases/tag/v1.6.2) at
2026-09-09 10:32:58 UTC from `eb8a204b745d78386deffeb42bb5029c55c8a54d`.
[Focused CI](https://github.com/meiiie/neko-core/actions/runs/34340401375) passed:
293 affected-subsystem tests and six bootstrap/prebuilt tests on each of Windows,
macOS and Linux, zero failures. Types, lint, policy and binary lifecycle gates
passed. [Release](https://github.com/meiiie/neko-core/actions/runs/34340657696)
passed all five builds, native artifact smokes, publication and the site-version
check. All 17 expected assets are public; latest resolves to v1.6.2. The owner
requested focused tests; no new full-suite or ProgramBench campaign was run.

Site Worker `4009600a-808d-4f6d-ab12-482db7f68203` deploys the updated baked
fallback. One local edge initially retained v1.6.1 within the existing ten-minute
cache window, then self-refreshed to v1.6.2. Custom-domain HTML, Worker-origin
HTML and `/__release` now agree, and both installer paths reach the correct
main-branch scripts. No cache-policy, DNS, feedback-service or translation
deployment was changed.

Verified the exact 17-asset set and all five SHA-256 sidecars against GitHub asset
digests. The downloaded Windows gzip is 41,152,700 bytes; its own digest and the
decompressed 93,909,504-byte executable match published metadata. The executable
reports `neko-core 1.6.2`, SHA-256
`4831ef17f6236a8853d155b16952206719a595306d20cfe5f3dfcf656fd56a55`.
GitHub CLI's large-asset transfer stalled before receiving data; direct HTTPS
completed, preserving the partial file and resuming the final 3,846,332 bytes
with HTTP 206. The artifact was downloaded separately, not installed over the
owner's running Neko. No other platform's binary was executed locally.

## 2026-09-09 - v1.6.2 candidate and separate translate.js rollback

The owner requested only the preceding Neko efficiency improvements, focused tests,
and a v1.6.2 release. The independent translate.js PoC was moved to a recoverable
local archive outside this repository. It added no production files, dependencies,
account configuration or deployment; none of it is included in this release.

CI gains an explicit `efficiency` dispatch scope covering the affected context/cache,
agent/completion, diagnostics, terminal warning/sound and Harbor protocol contracts.
Automatic CI and the default dispatch still run the full suite. This candidate uses
`[skip ci]` and must pass that cross-platform dispatch before tagging; all artifact
smokes remain required. Publication and exact verification results will be recorded
after they are observed, not inferred from the version bump.

Local candidate gate on Bun `1.4.0+34cbb9a40`: **293 passed, zero failed** in
`efficiency`, `anthropic`, `turn-context`, `agent`, `cost`, `completion-contract`,
`completion-supervisor`, `completion-lift`, `run-outcome`, `chat-ui`,
`harbor-host-runner`, `vietnam-sovereignty` and `completion-sound` test files.
Six bootstrap/prebuilt tests also passed; the first packaging invocation omitted
the exact prebuilt variable, then the two skipped cases were run against the
built executable. No packaging check remains skipped. This is a focused release
gate, not a new full-suite or paid/live-model benchmark.

Typecheck, lint, production build (952 modules), PTY input, ACP and startup/exit
smokes passed, including fallback rendering. Three sequential real ConPTY
ghost/typing trials passed with one footer, typed echo at 179 ms and exactly
three synthetic localhost requests. Doctor/policy completed with the existing
explicit unconfined-auto, untrusted-project, disconnected-bridge and non-TTY
warnings. The binary is 93,909,504 bytes, 9,216 bytes above the published v1.6.1
Windows artifact. Redacted history scanning covered 866 commits without leaks;
the release diff and 64 relative documentation links passed validation.

## 2026-09-09 - harness efficiency implementation (pre-release checks)

Applied the portable parts of Anthropic's cost/performance guidance; the current
implementation initially retained version 1.6.1 before release preparation above.
See [EFFICIENCY.md](EFFICIENCY.md) for the canonical behavior and measurement limits.

- Stable project/identity/callable catalogs now precede dynamic runtime, Wiii and
  todo context. Anthropic uses up to three system-prefix boundaries plus one
  rolling conversation boundary; unsupported explicit caching is remembered for
  the adapter's current endpoint/model scope instead of provoking a 400 every call.
- Removed compulsory workflow/playbook writes and fixed source-count rituals;
  verification reuses valid evidence and does not invent toolchain requirements.
- Bounded unsupported-final verification to two nudges per unchanged mutation state.
  `outcome_unverified` remains failure, with durable call/result history and no
  action replay. Independent passing contract reviews can resolve it. The TUI
  displays the corrective final after streamed text and does not ring success for
  an incomplete turn. Harbor maps the new reason to existing `validation_missing`
  without changing its wire schema or frozen records.
- `/cost` adds bounded, private in-memory request timing, prefix-change, retry,
  repeated-read and verification counters. No raw text/digests are exported; no
  dependency, telemetry, paid prewarming or default model/effort change was added.

Verification on Bun 1.4.0 / Windows: **1,634 distinct tests passed, 12 environment-
dependent tests skipped, zero unresolved failures**, across four sequential shards,
261 final affected-subsystem regressions and six prebuilt/bootstrap checks. The
initial full run caught the old Harbor test expecting the provider's raw final
despite missing evidence; its expectation now requires the truthful unverified
final while retaining all secret-redaction, failed-validator and usage assertions.
The additional Harbor regression covers unknown-outcome protocol compatibility.
Skipped checks require hidden-oracle containment or live SRT; they are not claimed
as verified. ProgramBench and paid campaigns were not run.

Typecheck, lint and production build passed (952 modules). Build smokes passed
real PTY input, ACP v1, first-frame/header synchronization and ordered terminal
exit. A real ConPTY ghost/typing run used a localhost deterministic SSE server:
one fixture request, typed echo in 182 ms, no duplicate footer; no provider quota.
Doctor/policy passed with visible warnings for untrusted project configuration,
unconfined auto mode, offline Browser Bridge and non-TTY execution. These are not
claims of OS confinement. Relative documentation links and `git diff --check` passed.
A generated 6 KB PowerShell module-analysis cache remains untracked under
`Microsoft/Windows/PowerShell/`; execution policy rejected its cleanup.

The compiled Windows artifact is 93,909,504 bytes (9,216 bytes above the recorded
v1.6.1 artifact); this is not a cross-platform size claim. A synthetic diagnostic
smoke of 1,000 requests with a 109 KB prefix took 294 ms and retained 64 latency
samples. This measures instrumentation only, not task speed or model quality.
Live cost savings, effort calibration and quality non-inferiority remain unmeasured;
they require an authorized fixed-task paired evaluation, not transferred article scores.

## 2026-09-09 - v1.6.1 released

Published [v1.6.1](https://github.com/meiiie/neko-core/releases/tag/v1.6.1) at
2026-09-08 18:17:03 UTC from `083c19ccddf5155587b87e700d63b83d6e0c8a74`.
[Focused CI](https://github.com/meiiie/neko-core/actions/runs/34261639979) passed on
Windows, macOS and Linux; [release](https://github.com/meiiie/neko-core/actions/runs/34261988680)
passed all five builds, publication and the website version check. All 17 expected
assets are public and latest resolves to v1.6.1.

Downloaded the Windows gzip asset (41,150,599 bytes), decompressed it to 93,900,288
bytes, matched both its sidecar and GitHub asset digest
`6ddedeaa4ba4998b45c315b0399040bc923c3eb851a1e5bf844d48d4ff0f199f`, and executed
`--version`: `neko-core 1.6.1`. Core agent/authority/completion files are unchanged.
The published v1.6.0 Windows binary was 93,883,904 bytes: this patch adds 16,384 bytes, not the
314.2 MiB optional ChatGPT package. No new runtime dependency was added.

Feedback Worker version `d9623edc-e6c2-4dac-9b14-ac27039593ee` is deployed and
`/health` returned ready. No real feedback report was resent. Site Worker version
`aac81c42-56f0-4a75-816c-384809a7c75f` serves v1.6.1 in HTML and `/__release`;
both installer routes still redirect to the correct main-branch scripts. The
site's baked fallback was updated as well.

Secret scan: 863 historical commits and the staged release diff passed redacted
gitleaks. Fallback startup and three real ConPTY ghost/typing runs passed. The
last local rebuild initially hit EPERM while a ghost probe owned the executable;
after that probe exited normally, rebuilding and all artifact smokes passed.
The isolated real-package probe copy remains local because temporary-directory
cleanup was rejected by the execution environment. No user installation was deleted.

## 2026-09-09 - v1.6.1 candidate: automatic ChatGPT repair

The owner authorized release and focused testing only. Automatic preflight now
repairs Neko-owned incomplete/outdated Codex packages before the model request,
preserving credentials and terminal drafts on failure/cancel. First-time setup
still asks once; no external CLI is replaced. Metadata/downloads, extraction,
signature checks and the local protocol probe honor cancellation. A cross-process
installation lease serializes repairs; a second repair reuses the verified result.
No tools are replayed and no model is silently substituted.

Focused gate: **155 passed, zero failed** (153 in nine affected test files, one
narrow feedback viewport test, one digest fixture test). Includes failed/cancelled
preflight with zero RPC/tool calls, preserved draft + successful retry, and concurrent
repair/cancel. Typecheck/lint and production build passed (951 modules); real PTY
input, ACP v1 and startup/exit probes passed. An isolated installation of the real
OpenAI 0.153.4 Windows package also passed async extraction, signatures and one
Code Mode tool round trip against a synthetic localhost model: no paid inference.
Global support files and the original feedback report were left untouched.
The feedback Worker also passed generated types and local D1/email integration.
Doctor/policy completed with expected trust/auto-mode/non-TTY warnings; these were
not hidden or reclassified as successful confinement.

CI has an explicitly selected `codex-feedback` dispatch scope for this authorized
patch; automatic CI and the default dispatch scope still run the full suite.
Release dispatch is allowed only on version tags. The candidate uses `[skip ci]`
to avoid a duplicate automatic full run, then explicitly dispatches focused CI
before tagging and dispatching release. Publication/deploy results follow when verified.
The first cross-platform gate caught Windows-package validation interpreting a
POSIX staging directory as a Windows path. Package contents follow the target OS;
filesystem paths now follow the actual root syntax. No assertions were dropped.

## 2026-09-09 - Code Mode support repair and shorter feedback flow (initial checks)

The first private feedback report described a missing `codex-code-mode-host.exe`
after ordinary chat succeeded. Its attachment contained assistant text, not the
underlying process failure, so it alone did not establish the cause. Local package
inspection confirmed that the old installer kept only the App Server executable.
The official 0.153.4 package contains the host and additional runtime resources.

At this initial checkpoint there was no version bump, push, release or Worker
deployment. Normal tools, authority, ACP, provider protocols and completion logic
are unchanged; ProgramBench remains paused.

- Install the complete official `codex-app-server-package` asset, preserve its
  layout, verify archive digest, expected entries/types, metadata and applicable
  binary signatures, then atomically activate. Incomplete same-version packs are
  repairable without `force`; failed installs retain the prior pack. Discovery and
  launch reject incomplete managed packages with `CODEX_SUPPORT_INCOMPLETE` and
  `/support chatgpt install` guidance; credentials are not removed.
- Installation now exercises actual Code Mode and one dynamic-tool callback using
  a synthetic localhost model service, rather than only the initialize handshake.
  The official Windows 0.153.4 package passed this probe in an isolated home: two
  local response requests, one callback, no paid model inference. Download size was
  109.0 MiB; installed files were 314.2 MiB. This remains an optional external pack,
  not an embedded dependency in the base Neko executable. Other OS live probes and
  the reporter's account have not been verified here.
- `/feedback`: private notes, then sharing summary/send. Conversation/tool text is
  off by default; optional full JSON view, note editing and secondary exports remain.
  ChatGPT basic diagnostics identify local support state/version/component with
  fixed codes, not raw paths, credentials or stderr. Wire v1 is unchanged. Email
  copy no longer asserts that the submitter read every byte of the attachment.

Focused checks passed for archive safety/repair, discovery, feedback consent and
revocation, exact preview/upload matching, duplicate clicks, cancel/disconnect,
ChatGPT voice and digest-pinned discovery. A real Ink/virtual-terminal 80x24 test
keeps feedback consent/actions visible with long notes. Full local gate: typecheck
and lint passed; **1,612 tests passed, 14 skipped, zero failed** across 150 files.
Doctor and policy exited successfully with the expected local trust, auto-mode,
bridge and non-TTY warnings. Production build bundled 949 modules; real PTY input,
ACP smoke and first-frame/exit lifecycle probes passed. The feedback Worker passed
generated-type checking and local Miniflare D1/email integration; dry-run only,
no deployment. Raw user feedback was not copied into the repository or resent.

Reference: [official package layout](https://github.com/openai/codex/blob/rust-v0.153.4/scripts/codex_package/layout.py).

## 2026-09-08 - v1.6.0 released

Published [v1.6.0](https://github.com/meiiie/neko-core/releases/tag/v1.6.0) at
2026-09-07 18:05:14 UTC from `adbb74cd518ce60d85bb8d80b186066c9b529420`.
[CI](https://github.com/meiiie/neko-core/actions/runs/34149740541) and the
[release workflow](https://github.com/meiiie/neko-core/actions/runs/34150128559)
completed successfully, including Linux/macOS/Windows, the feedback Worker,
native input/ACP probes and both startup renderers. All 17 assets are public and
`releases/latest` resolves to v1.6.0. The Windows gzip was downloaded, decompressed,
verified against its SHA-256 sidecar and executed: `neko-core 1.6.0`.

Final local UI checks: 27 pass, 185 assertions; production build: 946 modules;
real ConPTY ghost/typing: three passes using three synthetic localhost requests,
no external model calls. Final scroll probe: 12 ms first response / 189 ms settle,
with startup, resize, slash menu and keyboard checks passing. Doctor/policy retain
the expected local untrusted-project, unconfined-auto, offline-bridge and non-TTY
warnings. No new root runtime dependency was added.

Local aggregate runs also reproduced benchmark-supervisor timeouts during heavy
host load (94% total CPU observed). All three supervisor cases later passed in a
fresh targeted process, but this does not establish the full cause of their
combined-run variability. Failed logs were retained alongside passing runs;
cross-platform CI on the tagged commit is the complete clean-suite record.
ProgramBench remains paused, and none of these test runs is a benchmark score.

Deployed the website fallback with Worker version
`308c76e7-7a8f-4944-bca6-301d16046805`; its HTML and `/__release` both report 1.6.0.
The feedback backend remains the previously verified deployment below. Inbox
placement of feedback emails is still not independently verified.

### Candidate investigation

Owner authorized release of the provider repairs, dynamic ChatGPT catalog, private
feedback flow and repository-documentation refresh. No completion-controller,
authority or session-schema changes; ProgramBench remains paused.

Reproduced the remaining completed-turn resize failure before resize was even
attempted: the fixture depended on personal configuration and a fixed 450 ms
turn-completion delay. The fixture now uses an isolated home, waits for the final
answer and idle frame with a bounded deadline, and always unmounts/restores its
environment. Its original resize/Ctrl+Up no-ghost assertions remain intact and pass.
The previous meeting/handoff timeouts passed again in full sequential shards,
without changing those tests. A separate supervisor fixture sometimes terminated
before the child's signal handler was installed. Its existing termination seam now
waits for a bounded ready marker before invoking the real process-tree terminator;
the supervisor's 750 ms timeout, dead-PID assertion and 10-second overall bound stay
intact. The output-cap fixture yields between writes instead of saturating the
event loop, and temporary-directory cleanup retries short Windows handle-release
delays. These are fixture changes, not production timing or benchmark-score changes.

The initial candidate passed all 1,606 local tests (14 existing skips), typecheck,
lint, doctor/policy and production build. Its real ConPTY fallback-renderer gate
then reproduced a missing first header row. `wrapStdoutForSync` returned the raw TTY
when both sync support and the differ were disabled, bypassing its own filtering
of Ink's sync brackets and the internal caret sentinel. The wrapper now applies
that filtering to all TTY renderers; non-TTY streams remain unchanged. Added a
targeted regression, first-frame diagnostic output, and a fallback-renderer gate
in CI and every native release build. The source lifecycle probe passes after
the fix; the complete candidate gate must be rerun before tagging.

The subsequent full rerun exposed the known handoff-spool fixture timeout. A
separate timing probe measured 10,443 ms creating 1,025 files versus 711 ms listing
the spool. Moved mass file preparation into a separately bounded 30-second setup
hook and a distinct fixture directory. The actual scan still has its original
5-second test timeout and all 1,024-entry/truncation assertions; no store code or
production limit changed. Temporary timing instrumentation was removed.

The real scroll probe then found a narrow-window slash menu overflowing the
viewport: multiline descriptions exceeded the fixed ten-item height estimate.
Suggestions and their footer now truncate to single rows, and item count respects
terminal height. Extended the existing short-window simulation to 72x20 and 40x10,
including keyboard selection/completion. Updated the probe's stale second-item
expectation from `/cost` to the newly added `/feedback`; it only completes the
command and never submits a report. The normal scroll metric itself was
27 ms first response / 180 ms settle; this is a workstation observation, not a
compute-matched performance claim.

The Worker typecheck and local real D1/email-binding integration pass. Added a
dedicated Linux CI job for them, without credentials or live email. Full local,
cross-platform CI and release artifact results are authoritative in the release
workflow; do not equate the candidate version string with successful publication.

## 2026-09-07 - Private feedback email service deployed (pre-release checkpoint)

After owner sign-in, verified the destination `meiiiekhp888@gmail.com`. Dashboard
general Email Sending requires Workers Paid, but the official verified-destination
Email Routing binding works on Free. No plan upgrade or website/general routing
change was made. An initial D1 creation returned auth error 10000; a later explicit
APAC creation succeeded without changing credentials/scopes. Its precise cause was
not established.

Deployed the dedicated `neko-feedback.holilihu.online` Worker, version
`c3da976c-c51b-4884-8d81-ba17e2e230e9`, with restricted sender/receiver, server-only
IP hash secret, D1 receipts, atomic daily admission limits, and scheduled retention.
Report bodies stay out of D1 and application logs. There is no public report listing,
SMTP secret in the CLI, paid model call, or durable raw-payload retry queue.

The real email binding accepted synthetic reports of 454 and 500,512 bytes. Both
duplicate submissions returned their existing receipts; D1 contains two accepted
rows. Gmail Inbox placement remains unconfirmed. No real user logs were sent.

CLI flow: separate notes editor, optional text/tool log, exact scrubbed preview,
explicit send or local export. Save first, send once, then poll status; uncertain
outcomes preserve the local copy and never auto-resend. Real Ink regressions verify
Esc/Ctrl+C/unmount cancellation, queued command drainage and no model calls. Fixed
an uncovered edge case: reports made before choosing a model now use `unconfigured`.

Typecheck/lint pass; 13 targeted feedback tests pass (147 assertions), plus local
workerd/D1/email integration for deduplication, conflict, unknown outcome, quota and
privacy boundaries. Production build includes 946 modules and passes keyboard PTY,
ACP smoke, and startup/exit lifecycle probes. Doctor/policy complete with the same
local trust, unconfined-auto, offline bridge and non-TTY warnings. All 23 checked
relative links resolve; `git diff --check` passes. The API sender adds no root
dependency. Cloudflare development dependencies are isolated in their own package.
See [deployment instructions](../../cloudflare/feedback/README.md).

No version bump, installed-binary replacement, commit, push, release or ProgramBench
run. The broader suite's previously recorded failures below are not resolved by this
targeted work; a new CLI release still requires its full gate.

## 2026-09-07 - Cloudflare prerequisite check (historical; resolved above)

Owner approved Cloudflare. Created only the Email Routing destination for
`meiiiekhp888@gmail.com`; Cloudflare sent its verification message. Last observed
state at this checkpoint was pending owner confirmation. No session/report data was uploaded.

Email Sending list, domain inspection and enable for `holilihu.online` fail with
Unauthorized (2036), despite the CLI advertising both email write scopes. Cause
is not established; the Dashboard is at the existing-account sign-in screen and
has been left open for owner handoff. No DNS mutation was confirmed and no Worker
or sender was activated. Automatic `/feedback` sending remains unimplemented and
undeployed; local reviewed drafts remain available. No source/dependency changes,
paid calls, benchmarks, commit, push or release in this prerequisite check.

This checkpoint's blockers were resolved by the deployment entry above. Retained
here to distinguish its failed prerequisite calls from the later verified send.

## 2026-09-07 - Dynamic ChatGPT catalog and private feedback workflow (unreleased)

Removed the live model-name allowlist. Account metadata selects direct/native
transport and minimum Codex version; installed newer clients determine the catalog
compatibility query. Routing snapshots expire after five minutes and are scoped to
both bearer and selected account. Known direct bootstrap models retain their fast
first-turn path. Unknown future model fixtures cover discovery/routing/version gating;
this is not a promise that arbitrary future protocols or account entitlements work.

The owner selected `meiiiekhp888@gmail.com`. `/feedback` now provides a separate
notes editor, explicit optional current-session text/tool logs, bounded scrubbing,
an unabridged exact-attachment preview, and `.eml`/JSON export. No notes are sent to
the model. Tool arguments are scrubbed before an extra JSON encoding can hide key
patterns. No background telemetry, hidden provider state, images or credential-store
dump. Scrubbing remains best-effort; source/business content may remain.

Codex CLI 0.153.4's real feedback menu was inspected using an isolated home without
a model request and cancelled before upload. Cloudflare Email Sending returned
Unauthorized; Email Routing was readable but the requested receiver was unverified.
No email/address/domain/sender change occurred. Automatic sending is **not implemented
or deployed**; exported drafts say NOT sent. See [feedback contract](FEEDBACK.md).

Final targeted checks: 53 pass / 0 fail across five files, including real Ink notes,
preview and cancellation, account-switch invalidation and shared-refresh cancellation.
Typecheck, lint, doctor/policy, production build (944 modules), PTY keyboard, ACP and
startup/exit lifecycle pass. Doctor/policy retain expected local configuration warnings.
39 relative documentation links resolve and `git diff --check` passes.

The broader four-shard Windows run was **not green**: 1,596 pass / 14 skip / 3 fail
across 149 files. Meeting permission inspection and CLI handoff hit the default 5s
test limit; each passed when isolated, with unchanged assertions/timeouts. Fullscreen
`resize after a completed turn keeps the input row empty` still failed in isolation
at line 122: its fixed 450ms wait expired before `final answer`, before resize runs.
The screenshot showed a busy first turn, not a demonstrated geometry defect. The
cause is not established; do not dismiss it as unrelated or claim a full green gate.
Logs remain in the local `neko-feedback-gate-4853af44a45e43aca113489a408625b9` temp
directory. Later catalog account-scope and tool-argument scrubbing adjustments are
covered by the final targeted checks and build, not by a repeated full-suite claim.

No `src/core`, dependency, permission/sandbox, version, installed binary or benchmark
changes. No commit, push or release. Next: resolve the first-turn fixture failure,
then obtain the owner's email-service choice and verify sender/receiver before
implementing automatic submission. Do not ship a sender credential in the CLI.

## 2026-09-07 - Provider incident fixes and local feedback drafts (unreleased)

Fixed connection-override ownership when switching profiles, normalized the known
legacy built-in Z.AI Coding Plan endpoint, and added a preflight failure for explicit
Messages/OpenAI endpoint mismatches. ChatGPT transport now accepts its canonical Neko
control directory when launched exactly from user home, retaining project/junction/root
guards and all native-tool restrictions. GPT-6 Astra uses the shared native route,
live account catalog and a Codex 0.153.4 compatibility floor; other routes keep their
existing behavior. `/feedback` previews an allowlisted diagnostic draft and saves it
locally only. No hosted inbox, email delivery, or automatic telemetry was deployed.

Evidence: typecheck and lint pass. The Windows CI-equivalent four sequential shards
pass 1,592 tests, skip 14 environment-dependent tests, and fail none across 148 files.
An initial single-process run hit the existing fullscreen fixture's fixed 450 ms
completion assertion; its assertions/timeouts were not changed. The canonical shard
run retained and passed that test. Doctor/policy finish with the expected untrusted
project, unconfined auto, offline bridge and non-TTY warnings. Production build,
keyboard PTY probe, ACP smoke and startup/exit lifecycle pass.

A real Codex 0.145.0 App Server initialized successfully from the user-home cwd and
closed cleanly, without sending a model prompt. The local account-catalog probe was
unavailable; Astra entitlement and a live model response on the friend's account are
not claimed. No `src/core` or dependency changes, no ProgramBench run, no version bump,
commit, push or release. See [incident analysis](../research/provider-incidents-2026-09-07.md)
and [feedback privacy/hosted-phase proposal](FEEDBACK.md).

## 2026-09-07 - Working-instruction and state cleanup

Read the official GPT-6 Astra prompting and Codex AGENTS.md guides, then audited the
repository instructions against current code and release metadata. AGENTS.md now
routes to shared rules and scoped verification; CLAUDE.md is a short compatibility
entry. The Claude verify command now checks TypeScript/Bun instead of the frozen
Python port, and secret-scan uses redacted gitleaks. The obsolete Python port command
and unreferenced remote-sandbox sketch were removed; both remain recoverable in Git.

ROADMAP now records published v1.5.1 at `c03012a`. The duplicated self-improve state
and campaign narrative were reduced to canonical links. R6's local manifest and summary
were inspected and hashed: ten terminal results, two interrupted, six pending, and no
eligible improvement claim. EVALUATION holds the snapshot; execution remains paused.
The old self-improve runner is explicitly identified as a legacy unbounded, auto-commit/
revert workflow, not an approved maintenance command. Its implementation was not changed.

This is repository guidance/documentation work. Product sources, provider defaults,
runtime permissions, dependency versions, and benchmark artifacts are untouched.
The dated [Astra review](../research/codex-astra-instructions-2026-09-07.md) records
sources, applied decisions, and the verification scope.

## 2026-09-04 - v1.5.1 resumable compressed release transport

A field upgrade from v0.19.0 to v1.5.0 repeatedly timed out on a route delivering the 89.5 MiB Windows binary at
roughly 0.1-0.2 MiB/s. The old updater applied a total deadline and did not preserve a cross-process checkpoint;
the one-line installers also used process-specific staging and deleted partial data on exit. Increasing the
deadline would still discard progress after a later interruption.

The release transport now follows the same primitives used by current package installers: gzip archives reduce
the measured Windows transfer to 39.1 MiB, downloads stream to tag-stable partial files, HTTP Range and
Content-Range resume only from a validated offset, transient connection/HTTP failures receive bounded exponential
backoff, and a 60-second idle watchdog replaces the total wall-clock cutoff. The official raw-binary SHA-256 and
embedded version remain the trust boundary after decompression; activation remains atomic. A live probe against
the v1.5.0 GitHub asset returned 206 for an end-of-file range and the production downloader completed the exact
93,849,088-byte length without fetching the prefix again. The website's Windows button now serves a conventional
ZIP of the same binary, so manual downloads receive the same transfer reduction without requiring PowerShell.

The targeted updater and installer tests cover slow continuous progress, stalled reads, early EOF recovery,
range resume, a server ignoring Range, archive expansion bounds, persistent cleanup, and release asset accounting.
The exact release candidate subsequently passed the full suite: 1,581 tests, 16 explicit skips, and zero failures
across 147 files. The tracked Git history and working diff also passed the gitleaks gate.

Published as [v1.5.1](https://github.com/meiiie/neko-core/releases/tag/v1.5.1)
on 2026-09-04 at commit `c03012af31b81d04b13b8f65757f0f23d3cafe51`.

## 2026-09-04 - v1.5.0 host-shell routing and stabilization

Ordinary `neko` and `neko --yolo` sessions now route Bash directly to the same host and identity as Neko by
default. The model receives the exact execution target, current working directory, detected CLI toolchain, and
network behavior before acting. Computer Use remains a visible-GUI capability and is never a terminal, package,
download, build, test, or network fallback. Windows child consoles remain hidden, and long-lived processes use the
existing background-process path so they do not take over the user's desktop.

This is an explicit authority change, not a claim that host execution is sandboxed. Project trust, credentials,
permission gates, catastrophic-command seatbelts, and policy reporting remain in force. Users who select
`sandbox: true` keep the fail-closed OS sandbox with no silent host fallback. Independent completion review remains
read-only and sandboxed; ProgramBench remains isolated in its pinned networkless cleanroom.

The provider-agnostic completion contract, evidence receipts, bounded validation, and ProgramBench adapter are
included in the v1.5.0 source. The owner paused further ProgramBench campaigns until after the 1.5.0 release, so
the existing results remain diagnostic and no general controller-lift or SOTA claim is made.

The exact v1.5.0 release source passed typecheck, anti-slop lint, 1,579 Bun tests with 14 explicit skips and zero
failures, and 44 Python tests with three platform skips plus 33 subtests. Production compile, UI render, real-PTY
input, ACP handshake, startup/exit lifecycle, and three real-ConPTY ghost/typing runs passed. The scroll probe
measured 11 ms first response and 141 ms settling after a 15-event wheel flick. The ghost probe previously used
an 800 ms fixed wait and produced a false dead-input verdict under load; it now waits for the observable echo
under a five-second ceiling and reports measured latency. A SHA-256-verified official Gitleaks 8.30.1 portable
binary found no secret in the complete staged diff. Hosted Windows CI then exposed a cold CLI subprocess that
crossed Bun's generic five-second test deadline under shard load; a subprocess-specific 15-second allowance keeps
the exact policy assertions intact without changing production behavior.

## 2026-08-30 - Completion-system campaign

Neko gained an experimental provider-agnostic completion contract for explicit
closed-loop work. A separate supervisor builds the completion instrument before
implementation and reviews the artifact through a restricted read-only registry.
Criteria are observable outcomes, existing criteria cannot be weakened, new coverage
gaps cannot pass in the review that introduced them, and raw validator cases do not
cross to the implementer.

The ProgramBench 1.2.4 adapter keeps credentials and provider traffic on the host,
executes native tools in the official networkless cleanroom, records a privacy-bounded
trajectory, enforces one aggregate provider-call budget, and optionally scores through
the pinned Linux evaluator. Campaign manifests freeze task/profile/controller/replicate
cells and resume atomically.

Two one-replicate route/evaluator smokes scored 97/100 on `cmatrix` and 76/100 on
`bat`. They validate the adapter, not controller lift. `yj` repetitions exposed high
controller variance: one local-equivalent artifact scored 58/100, another 2/100, and
several valid runs ended without the required executable. Docker/preflight failures
are recorded separately. See [EVALUATION.md](EVALUATION.md) for the canonical ledger
and claim boundary.

R15 showed the current root problem. The model produced substantial source, but it did
not establish a buildable offline artifact early and exhausted the work window after a
dependency lookup tried to reach the network. ProgramBench correctly denied egress.
The contract controller now yields after a frozen number of implementation steps so an
independent review can expose a missing artifact or offline build path before the final
window. This treatment is opt-in for ProgramBench; ordinary `run()` behavior is
unchanged. The campaign measures time-to-runnable artifact, not merely edit count.

Live campaign telemetry now reports phase, coarse tool state, artifact checkpoints,
mutation epoch, validation state, and remaining work-window time every 30 seconds.
It excludes prompt/model text, arguments, commands, paths, observations, continuation
data, and credentials.

## 2026-08-31 - ProgramBench evaluator and frozen pilot

Frozen R2 completed five valid paired cells before infrastructure invalidated the
rest. The valid pairs showed a +43.67 point mean contract lift with exact one-sided
`p=0.0625`, which is promising but below the decision threshold. Contract delivered
all five artifacts while the matched single controller delivered none. One later
contract artifact lacked the required executable and remains a controller zero.

A transient DNS outage then exposed a mutable package-index lookup in the host
launcher. ProgramBench is now invoked from its primed cache with `uv --offline`.
Invalid-deliverable evaluator metadata is scored as a model/controller zero, while
network, evaluator, and Docker failures remain excluded. Campaign execution also
stops at the first infrastructure-invalid cell and preserves later work instead of
repeating the same outage. R3 then failed its first preflight before a model call
because the scrubbed launcher could not see the host-global cache. The launcher now
receives one canonical cache path outside the workspace while remaining offline; a
one-call smoke produced a valid trajectory in the networkless cleanroom. The frozen
R2 and R3 evidence was not rewritten; R4 starts from a new source snapshot. The R4
gate passed 1,579 Bun tests, 14 platform skips, Python protocol tests, typecheck, lint,
doctor, policy, and the production lifecycle build.

R4 stopped at its fourth cell and is infrastructure-invalid. Its first matched `fx`
pair scored 0 for `single` versus 28.77/100 for `contract`; the next contract replicate
failed to deliver an executable. The fourth single replicate reached the host deadline
with 73 provider admissions, 77 settled tools, and 25 artifact checkpoints, but a Z.AI
request did not settle after abort. The outer runner then entered remote-state teardown,
where cleanup created a new containment token and reused a ten-second transport window.
That cleanup timed out, so no terminal trajectory was written. The campaign correctly
stopped rather than converting the infrastructure fault into a controller zero.

The lifecycle boundary now races every provider call against the host abort signal,
ignores late deltas and usage, removes remote state without creating a new task token,
uses a separate thirty-second cleanup budget, and writes the terminal trajectory before
propagating teardown failure. Regression tests cover an abort-ignoring provider, direct
close semantics, and trajectory persistence under teardown failure. A live one-call
Docker smoke emitted a valid `artifact_missing` trajectory and left no owned process or
container. R4 remains immutable; the next full matrix is R5.

R5 produced one valid `fx` pair before the benchmark host was power-cycled for an
unrelated NVMe failure. The single arm delivered no executable and scored zero after
81 provider calls and about 3.53 million tokens. The contract arm delivered an
executable, passed its internal validator, and scored 15.11/100 after 68 calls and about
1.12 million tokens. This is a diagnostic +15.11 point, +1 artifact, -13 call, and
-2.41 million token delta; one pair has exact `p=0.5` and supports no promotion claim.

The interrupted R5 cell also exposed that the candidate cleanroom itself was not owned
by the Docker-daemon cleanup guard used for evaluator branches. A Windows process-tree
kill could therefore leave its seven-hour sleep container alive. The cleanroom now
receives the same random run label as a cell-scoped heartbeat guard that starts before
model work. A live `taskkill /T /F` probe removed the cleanroom, guard, and heartbeat
without host `finally` execution. R5 remains immutable and infrastructure-invalid; R6
restarts the full matrix with the repaired ownership boundary.

The repaired R6 candidate passed the complete pre-campaign gate: 1,579 Bun tests with
14 explicit platform skips and zero failures, 47 Python tests with three platform
skips, typecheck, lint, diff hygiene, doctor, policy, production build, PTY input, ACP,
and startup lifecycle probes. Docker ownership was empty; E: was healthy with no new
Disk/NTFS fault event since boot. Source is frozen for the 18-cell R6 comparison.

The first frozen `fx` pilot separated controller behavior from evaluator behavior. A
single-controller replicate used 93 provider calls and about 4.94 million tokens but
ended `artifact_missing`. Two contract-controller replicates produced artifacts; the
official ProgramBench 1.2.4 scoring path measured 24/100 and 35/100. The first used 51
provider calls and about 1.18 million tokens. These are diagnostic pairs, not evidence
of general lift.

The official evaluator's post-compile `docker commit` hangs on the current Docker
Desktop Windows backend. A pinned workspace-snapshot transport now restores the one
compiled workspace into each clean task container while leaving tests and scoring
unchanged. Calibration reproduced the known `cmatrix` 97/100 result and all 769 test
rows. Structured run records preserve model telemetry for missing artifacts, reject
evaluator summaries with top-level errors, and keep infrastructure failures out of
controller scores. Campaign manifests now freeze source and image provenance, emit a
paired aggregate report, and refuse resume after drift.

Windows Terminal can terminate Bun and all of its descendants before an in-process
`finally` block runs. The evaluator therefore has a Docker-daemon cleanup guard that
watches a credential-free heartbeat and removes only containers with the run's exact
label. A live Ctrl+C probe confirmed that both the evaluator process set and the guard
were absent six seconds after interruption.

The managed success path then reproduced `cmatrix` at 97/100 with the expected 506
scored tests and exact run ID, and exited with no owned evaluator, branch, guard, or
heartbeat left behind.

## 2026-08-28 - Stable 1.x platform

The stable 1.x platform includes the CLI and
Ink TUI, provider/account routing, durable sessions, ACP v1, governed native/MCP tools,
browser and Office integrations, OS sandboxing, global skills, verified updater and
rollback, and compiled Windows/Linux/macOS artifacts.

Wiii Workstation Awareness v1 is session-scoped ACP authority. Neko exposes the
Computer tool and dynamic workstation context only after strict capability
negotiation. Wiii owns provisioning, project binding, credentials, native identifiers,
and leases; Neko owns semantic preconditions, stable operation IDs, redaction, stale
state recovery, and best-effort release. Capability absence never falls back to local
Windows control.

ACP host profiles provide a separate exclusive tool surface for embedding products,
beginning with NekoCut. They do not narrow or alter normal Neko sessions.

## Historical verification snapshot (2026-08-31)

The completion/ProgramBench changes pass focused Agent/Harbor and Python protocol
tests. After the R4 lifecycle repair, a clean full Bun run on 2026-08-31 reported
1,579 passes, 14 explicit platform skips, and zero failures across 147 files in 238.40
seconds. The Python Harbor suites reported 47 passes and three platform skips. Windows Bash abort/timeout
teardown was stabilized at the product boundary: termination first waits for the
trusted `taskkill /T` result and scans CIM only if the leader is still alive. Five
stress rounds killed every grandchild without widening a production execution
deadline. Typecheck, lint, diff hygiene, doctor, policy, production compile, real-PTY
input, ACP handshake, and startup/exit lifecycle probes all passed before campaign
freeze. An earlier full-suite attempt with the Windows user TEMP on a nearly full C:
drive produced one `ENOSPC` fixture failure and three load timeouts; all four passed in
isolation, and the complete clean run used an outside-repository TEMP on E:.

## Objective and execution state

The harness objective and stopping rules are in [HARNESS-GOAL.md](HARNESS-GOAL.md).
Execution is paused; current progress belongs in ROADMAP and EVALUATION. No SOTA or
general-lift statement is allowed before the public claim gate is met.

## 2026-10-01 — Preserve type-ahead during TUI startup

Removed the pre-Ink DEC-2026 stdin probe from chat startup. On unknown terminals it consumed
ordinary keystrokes typed before the composer mounted. Known terminal support and NEKO_SYNC
are retained; unknown terminals now conservatively use ordinary output. Windows already skipped
this probe, so this change does not establish a fix for a reported Windows ten-second input delay.

Added a real-PTY startup-input gate to the build: both normal and --yolo, typing at the startup
title and at the first composer frame, subsequent edit retention, and clean exit. The prior
compiled binary failed the early-input case; source and compiled candidate pass all four cases
on dot Linux/Bun 1.4.0. Focused sync/text-input checks: 28 pass; typecheck, lint, compiled UI,
raw-keyboard, and startup/exit checks pass. Six baseline isolated-home launches painted in
345–397 ms; four candidate cases in 229–247 ms. Small local samples, not Windows or percentile
benchmarks. No provider requests were made; OpenCode execution-environment egress remains separate.

Cross-platform CI caught remaining pre-composer input loss on macOS after removing the probe.
Startup now enters raw mode before emitting the terminal title, leaving queued bytes for Ink
instead of transitioning from a partially typed canonical line at mount. Normal teardown and
the exit hook restore the previous raw mode. Linux typecheck/lint and the complete build gate
pass with this change; cross-platform CI must pass before merge.

## 2026-10-02 — Read-only task checkpoint status and offline endurance

`neko task-session status <id>` now validates and inspects the checkpoint without taking
its writer lock, constructing a runtime, advancing revisions, or exposing transcript and
lock-token contents. It reports checkpoint digest, revision, message counts, in-flight
assistant count, and observed lock presence. Root, config and host authority still must
match. Lock presence is not liveness proof and never authorizes automatic unlinking.
This improves diagnostics for interrupted sessions; it does not implement stale-lock recovery.

Added a deterministic 360-turn task/root memory endurance regression with clean restarts,
exact transcript/memory comparisons, wrong-root refusal, and retired-scope checks (1,124
assertions). This uses an injected runtime with real session persistence and memory tools;
it does not establish real-model long-context accuracy. The separately requested live
Bunny 320-turn run remains incomplete after an execution-environment network denial.

## 2026-10-02 — Complete checkpoint transcript viewing (resume follow-up)

The ordinary `/transcript` path advertised a full thread but clipped prose to12 rows,
other entries to4 rows, and tool observations to400 source lines before rendering.
Searching could count a deep match without ever displaying its matching text.

- Full replay now preserves the checkpoint's tool output. The ordinary viewer indexes
  wrapped grapheme offsets and creates strings/Ink rows only for its visible window.
- Large layouts yield during preparation and cancel on close or replacement. Literal
  search navigates to actual result rows; Tab/Shift+Tab move between matches. A stable
  message ID and text offset preserve the reading position on width changes.
- Native Linux TUI inspection exposed a flex-shrink issue that silently dropped rows
  when the viewer shared a fixed-height fullscreen parent. The viewer and viewport
  retain their required height and header/footer stay single-line; a regression covers
  consecutive output rows alongside flex siblings.
- Verification: focused layout/viewer tests, existing UX/scroll tests with isolated
  writable HOME, typecheck, lint, compiled Linux binary, and manual native-terminal
  `/resume` → `/transcript` → deep search. Synthetic fixture:320 prompt/answer pairs
  plus600 tool-output rows; native output599 and exact search result300 observed.
  These are UI checks, not a320-turn live-model endurance pass or Windows validation.
- Initial UX runs under the executor's read-only default HOME failed on both baseline
  and candidate. Isolating HOME resolved those harness failures without weakening tests.

Scope limitation: this reads messages still present in the checkpoint. It does not
restore originals discarded by earlier compaction, add a durable display journal,
page history from disk, or remove the main resume screen's current clipping. Those
remain separate work; no release or complete-resume-performance claim is made.

### 2026-10-02 — Transcript review follow-up

Addressed the two post-merge PR83 review findings: full replay no longer computes
unused tool summaries, and literal transcript search no longer compiles user text
as a regexp. Unicode expanding case folds retain original row offsets. Pasting a
search over4096 characters is rejected visibly without silently changing the query.
On the pinned Bun runtime, a1,000,000-character query did not reproduce the reported
regexp exception, but took about1.19s before the change versus about1.2ms after;
these are single synthetic search measurements, not general UI latency claims.
New regressions cover the large query and rejected paste while retaining prior
search, full-content, Unicode, cancellation, resize and consecutive-row checks.

## 2026-10-02 — Durable main-screen resume history

The TUI now writes a display-only, task/root/session-bound history separately from
provider context. Immutable hashed chunks are checkpointed before their references;
backward pages preserve originals across compaction and restart. Scrolling does not
call the provider or restore archived turns to model context. Pending streamed text
and unknown-outcome tool headers survive interrupted checkpoints. Legacy checkpoints
can seed only the visible content they still contain; already-discarded originals
cannot be reconstructed. Existing opaque-reasoning visibility rules remain unchanged.

The fullscreen main conversation loads older pages while scrolling. Large blocks
use cancellable offset indexes and lazy row windows; rich cache size is bounded.
Restored tool output, including previously summarized results, is accessible directly
in main scrollback without the eight-row/200-column preview cap. The former simulator
expectation of hidden resumed web output was updated to assert reachable original
content, in accordance with the new resume requirement. Normal live tool summaries
remain unchanged. Reading anchors survive page insertion; End explicitly returns to
the tail. Async session writers capture their store directory before deferred saves.

Local verification includes 320 synthetic pairs, actual mock-provider compaction,
restart, Home reaching the first prompt without model calls, and 600-row/wide tool
output. The broader offline suite initially passed 1,917 tests with 40 skips and one
obsolete collapsed-replay assertion; the updated simulator passed 15 with 5 skips.
Updater tests ran separately without the offline UI stub: 20 passed. Typecheck, lint,
compiled UI, real PTY keyboard, ACP initialize, startup lifecycle and early-input
checks passed. The local UI suite stubs update discovery/install to avoid incidental
network access; production update behavior is tested separately. The lifecycle fixture
now disables update checks in its own temporary configuration.

Three compiled Linux PTY trials used a synthetic 641-entry archive with 3,000 code
lines and a two-message model checkpoint. Composer appeared in 386–468 ms, typed input
in 43–67 ms after that, and Home reached the oldest prompt in 552–1,144 ms. Small local
samples only; not Windows latency evidence or real-model long-context accuracy.
Cross-platform CI and mixed-client display-history coverage remain acceptance work.
No release is made by this change. The separate Bunny endurance trial remains blocked
at 55/320 graded turns; these UI tests do not turn that result into a pass.

Native verification exposed a further real rendering defect: a cheap unwarmed fallback
row could exceed terminal cell width, wrap beyond the frame-differ band, and leave
stale suffix text above the composer. Fallback rows now honor the actual viewport
width in grapheme/cell units. ASCII, CJK and joined-emoji regressions cover the bound;
native re-recording confirmed the stale suffix was gone. Home now batches backward
page reads before publishing one viewport update, avoiding repeated layouts of
intermediate pages while keeping input/cancellation live. The sticky-prompt fixture
now waits for a genuinely laid-out multi-row reply rather than its one-row fallback,
so its PageUp actually tests an offscreen prompt instead of a timing-dependent row.

The final native clip is an unedited 69.7-second recording of the terminal window
only (H264, 1178x808). It shows the compiled binary, startup typing, Home reaching
HISTORY_PROMPT_0, continued typing, PageDown, End and long-code scrolling. The source
fixture is explicitly synthetic and makes no provider calls. Final recorded binary
SHA256: cf154f157728d6d09255b57c51bd58ff7dd1a995a222cd2ea5ac29c8c8b0297b.

Final local verification after the native findings: 1,919 passed / 40 skipped /
0 failed across 192 files with only update discovery/install stubbed; the updater's
20 tests / 75 assertions passed separately without that stub. This is explicitly
scoped offline verification, not an unmodified monolithic-suite claim. Final typecheck,
lint, doctor/policy and full compiled build smoke passed, including real PTY keyboard,
ACP initialize, lifecycle and four normal/YOLO early-input cases. The rebuilt binary
hash matches the one in the delivered native clip. Cross-platform CI is not yet run.

### 2026-10-02 — Resume welcome ordering correction

Owner review of the native video caught saved code above the welcome mascot. Display hydration and backward pagination prepended history before every existing line, including the welcome. Keep the welcome first in both paths; preserve chronological history and trailing notices. Added short startup ordering coverage and an assertion that Home after 320-pair compaction/restart leaves the welcome before the earliest prompt. Wait for the asynchronous welcome layout in the assertion.

Verification: 88 relevant UI tests passed, 5 skipped; typecheck, lint and full build smoke passed. Native compiled Linux terminal recording (35 seconds) confirms tail resume, typing, Home, End, and repeated Home with the mascot preceding the oldest history. Synthetic history, no provider calls. Binary SHA-256: 403e4ed87dfb6cfdebc1f8377e5d903d1d516e77b9181e5475cf1e8aac67e2a4. This focused UI correction does not constitute new cross-platform CI or release validation.

### 2026-10-02 — Cross-client history, full find and task FIFO acceptance

Owner requested deeper interaction/performance review and verification of the long-session memory research. Reproduced and fixed stale display coverage after a headless checkpoint update. Archive references now optionally bind an exact working-checkpoint count/digest. An unchanged prefix admits only the new suffix; changed/unknown coverage preserves original history and labels a recovered snapshot rather than guessing overlap. Busy checkpoints cannot claim complete coverage. The legacy TUI snapshot clones working messages before awaiting display I/O.

Main Ctrl+F now indexes complete visible text with cancellable TranscriptLayout preparation and lazy visible rows, loads earlier archive pages while search is active, reports preparation, and bounds accumulated query length. Regression finds tool row450 and an unloaded oldest prompt without Home; Escape and oversized paste remain usable. Rich warming now locates the actual visible line by binary search before bucket quantization, avoiding unwarmed first prompts after Home.

A controlled hanging-provider test reproduced a task FIFO guard conflict: a sole queued task command was rejected by the queue-draining guard after the turn settled. A narrow dispatch marker now permits that command with the FIFO locked; trailing queued input still blocks switching. Source-lookup test shutdown now uses a visible read-only status barrier rather than treating a provider callback as turn completion. No production quiescence/authority guard was weakened for test teardown.

Final offline UI suite:1930pass40skip0fail,13244assertions,1970tests/193files,117.44s. Updater separately:20pass75assertions. Release discovery/install stubbed only in the UI suite, as documented earlier; no live provider. Typecheck/lint/full build smokes pass. Native terminal video65.15s confirms deep search row1500, Escape, Home/PageDown/End, typing, terminal column/row changes through font zoom and restore. Exact compiled SHA25678f4056ee78ee27bb755deabc7723f701b5f9b0473cbc192e7738dfd06e0c8d1.

Cold index diagnostic of933890codeunits/1000blocks/28000rows took~435–465ms, literal search~1.4ms, visible rows~0.22–0.30ms; event-loop timer gaps~12–13.5ms. RSS rose~110–113MiB while retained JS heap after explicit GC rose~2.47MB. These local samples are not production percentiles; full-history text still loads in memory, and very-large-archive scaling remains an explicit limitation.

PR80's360offline persistence/memory regression and real atomic-replacement status test passed again. PR82 remains a separate unintegrated prototype. Additional adversarial characterization in that worktree establishes mechanical scope/CAS integrity but also confirms semantic citation/supersession and durable projection-restart gaps. No real-model320-turn result, new PR publication, cross-platform candidate CI or release is claimed.

## 2026-10-02 — compaction fidelity and continuation UX

A live Z.ai Coding Plan / GLM-5.3 run found a small compact saving only about four
estimated tokens, draft Home/End navigating history, interruption markers disappearing
on resume, and automatic tab titles adopting summary text. The candidate protects
complete user instructions and existing capsules in summarizer input, bounds other
observations, and refuses an oversized mandatory input rather than silently dropping
its middle. A full candidate must provide positive estimated savings; the TUI also
skips prefixes below 256 estimated tokens and requires 64 estimated tokens saved.
These thresholds are engineering heuristics, not measured provider billing optima.

Compaction now accepts cancellation, rejects late results after abort, and is also
cancelled through shared interrupt controls and on unmount. The TUI keeps drafts on
cancel, displays elapsed time rather than an invented percentage, persists interruption
markers, and derives automatic titles from original-request metadata. Session metadata
cache v2 rebuilds old summary-derived titles. Home/End edit a nonempty composer; Ctrl
chords retain transcript navigation. Empty pickers explain how to recover.

Dated primary-source analysis is in ../research/COMPACTION-2026-10-02.md. A targeted
paired live test used three synthetic cases, three repetitions and rotated full/old/new
arms with identical input digests. Full context passed 9/9; the pre-hardening compact
passed 3/9; the candidate passed 9/9. Failures in the old path concerned middle-of-message
corrections and changed task/write scope. These are text decisions with tools disabled,
not a security-bypass test or a held-out SOTA benchmark. Median total time including
summary generation was 4.0s / 29.6s / 28.8s respectively. Fewer characters are not proof
of lower billed cost. A separate earlier 40-turn baseline passed ten recall probes,
three compactions and one process restart; it does not prove indefinite endurance.

Local checks before the final interrupt-cleanup review passed 1,941 tests with 40 skips
using offline update-discovery stubs, plus 20 updater tests separately. Typecheck,
lint, compiled UI, PTY input, ACP and startup probes passed. Native Linux recordings
verified draft editing, cancellation, a queued prompt processed after compact, correct
recall after about 3.2k estimated tokens were freed, and interruption/title recovery.
Final CI must validate the exact published candidate; skipped platform/UI coverage,
provider portability and the separate experimental memory integration remain explicit
limits. No release is implied by this entry.

After the interrupt-cleanup review, the same local gate passed again: 1,941 passed,
40 skipped, 0 failed / 13,288 assertions, plus 20 updater tests / 75 assertions.
Typecheck, lint and all compiled build/PTY/ACP/startup probes also passed. The cleanup
regression verifies that unmount aborts the outstanding summary request as well as Esc.

### 2026-10-02 — extended local compact verification (unpublished)

- Live Coding Plan trial completed 200/320 turns, 46/46 recall probes and 20 compactions across four tasks/two roots; environment denied api.z.ai at turn 201. Remaining trials were not substituted with another provider.
- Actual process exit without coordinator close preserved checkpoint and lock; load failed closed. Automatic crash recovery remains unimplemented.
- Resumed conversations no longer show the empty first-run suggestion. Six focused display/resume tests, typecheck, lint and build passed; preceding full local gate remains 1,961 pass / 40 skip.
- Raw loaded display history can grow with Home/search despite bounded viewport rendering. Recorded storage/accumulation diagnostic and outstanding limits in the dated compaction review. No release, new PR or cross-platform CI result claimed.

- Follow-on fixes: reject an already oversized summarizer request estimate before calling a small-window provider; bind sticky prompt pointer targets to the painted frame's semantic ID. The latter fixed a reproduced React/render race rather than relaxing the click assertion.
- Final Linux gate: 1,945 tests with updater stub plus 20 updater tests separately, 40 skips, zero failures; typecheck/lint/build/PTY/doctor/policy completed. Native offline prompt 65/57 navigation verified on 43f3189ece0c… . Earlier live 200-turn evidence predates these two follow-on fixes; network policy still blocks further Coding Plan calls.

## 2026-11-08 — LifeMate domain adapter review

Completed 144 valid GLM-5.3 trajectories via the existing zai/Anthropic provider. Fixed missing system policy when history is preloaded (f8f8edf); invalid candidate pass retained separately. Domain text-history composition improves local fit/check matcher score and request count, but loses two check states; no production promotion. Native history/repair not selected. Shared coding runtime, providers and installed CLI unchanged. Evidence: neighboring artifacts/neko-domain-train-20261107/REPORT.md. Solo implementation and review; no subagents or automation.

## 2026-11-11 - Dream cross-platform fixture correction

PR #92 CI exposed three display-history fixture failures on macOS and Windows.
The fixture passed its raw root while Dream and the real task-session UI use the
admitted canonical root. A symlink/junction fixture now reproduces that mismatch
on Linux too; all display fixtures use the admitted task root. The three failures
were reproduced before the fix and the existing assertions are unchanged. No
production identity check, path boundary, or source-selection behavior was relaxed.
Fresh Bun 1.4.0 verification: 34 scoped tests and the full suite (2,090 passed,
40 skipped, zero failed), typecheck, lint, diff check and redacted fix-diff secret
scan passed. Cross-platform CI must confirm the corrected candidate.

## 2026-11-11 — Dream summary freedom and filename guidance

Removed the independent 120-character Dream summary cap without truncating content or expanding injected recall. Retained Neko's total response, source, citation and runtime budgets, and documented that these are engineering choices rather than Anthropic's internal specification. Requests now enumerate allowed memory filenames and explain that correction/related links reference files, not claim titles. Invalid filename diagnostics identify the claim field without echoing untrusted output. Added long Vietnamese summary, retained-budget, link-error and second-pass prompt regressions.
