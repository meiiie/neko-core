# 2.1.0 release candidate record

- Base: main `0b7f47a217f77b32e2f70323f669c7445bdc0287`.
- Scope since v2.0.1:
  - Added pure hexagonal Neko Live core modules (`src/core/live-dsl.ts`, `src/core/live-ports.ts`, `src/core/live-safety.ts`, `src/core/live-session.ts`) implementing incremental streaming line-by-line DSL parsing with frame-bound `@N` UIA references, a single-mutation observation barrier, monotonic generation-based Stop/takeover cancellation, and a deterministic 5-outcome safety gate (`allow | ask | deny | observe | takeover`).
  - Added Windows 11 native floating Companion HUD (`skills/computer-use/scripts/live-hud.ps1` + `live-hud.i18n.txt`, Win32/WinForms GDI+, `WDA_EXCLUDEFROMCAPTURE`, `Ctrl+Alt+N` summon, 4-mode switcher, inline Confirm/Deny bar, instant Stop) and separate click-through Guide/Cursor overlay (`skills/computer-use/scripts/live-guide.ps1` + `live-guide.i18n.txt`, WinForms `VirtualScreen`, `WDA_EXCLUDEFROMCAPTURE`, Double-Esc excluding auto-repeat, Drive-only physical mouse takeover).
  - Added isolated `ResidentUiaHost` live capture/executor (`src/adapters/live-computer.ts`, no ambiguous mutation fallback retry), Windows/terminal companion host (`src/adapters/windows-companion.ts`), live runtime composition root (`src/adapters/live-runtime.ts`), and recognition-only push-to-talk extension on `BrowserVoiceSession` (`src/adapters/browser-voice.ts`).
  - Wired `neko live` CLI entry (`bin/neko.ts`), `/live` TUI slash command (`src/ui/commands.ts`, `src/ui/chat.tsx`), registry introspection (`src/adapters/registry.ts`), project-trust rejection of privilege-bearing `live_*` keys (`src/adapters/project-trust.ts`), and public SDK exports (`src/index.ts`).
- All 2.0.x and 1.x CLI, session, ACP v1, background input policy, and SDK contracts remain backwards-compatible; zero new npm dependencies were added.
- Version metadata (`package.json`, `src/shared/version.ts`) and baked site fallback (`cloudflare/site/public/index.html`) are coordinated.
- Local candidate verification is recorded in [WORKLOG](WORKLOG.md). Publication and all 17 release assets require cross-platform PR/main CI and post-tag verification.
