# 2.2.1 release candidate record

- Base: main `3324fb56ed105bf34e0516933daaf6fddb835151` (`v2.2.0`).
- Scope since v2.2.0:
  - Fixed real-world Windows 11 cursor warping and failed WPF clicks caused by touch-injection promotion (`Send-TouchTap`) in Neko Live mode by introducing a 3-tier non-hijacking input architecture across `skills/computer-use/scripts/resident-uia.ps1`, `skills/computer-use/scripts/live-guide.ps1`, and `src/adapters/live-computer.ts`.
  - Tier 1 (zero cursor move, zero focus steal): `buildResidentLiveRequest` routes `click_ref` on UIA `invoke`/`toggle` controls directly to native UIA patterns (`runtimeId`, `noPhysicalFallback: true`), and `resident-uia.ps1` `scroll` (`inputBackend: "preserve"`) prefers native UIA `ScrollPattern` over the largest matching scrollable container.
  - Tier 2/3 (tagged cursor-preserving fallback): every `NekoResidentInputNative` `SendInput` mouse/keyboard record carries `NEKO_EVENT_TAG = 0x4E454B4F`. `ClickPreservingCursor` and `ScrollPreservingCursor` verify target window ownership via `WindowFromPoint` (`IsPointOwnedBy`, blocking occluded misclicks), settle 18ms, check for real user motion (`<= 8px`), and restore exact physical cursor coordinates (`dx=0, dy=0`) or yield immediately if the user moves.
  - Updated `NekoLiveInputMonitor` in `live-guide.ps1` to ignore only Neko's own `NEKO_EVENT_TAG` (`0x4E454B4F`) events rather than all injected events (`flags & 0x01`), preventing false takeovers during tagged cursor restore while tightening Drive takeover sensitivity from `64px` to `24px` for both local and remote-desktop users.
  - Added unit tests for `buildResidentLiveRequest` and script tag invariants in `test/live-mode.test.ts` and verified all 5 non-hijacking scenarios live against a real Windows 11 WPF `ScrollViewer` + `Button` + `CheckBox` fixture (`dx=0, dy=0`, 0 false takeovers, instant 30px takeover, occluded click refused).
- All 2.2.0, 2.1.x, 2.0.x, and 1.x CLI, session, ACP v1, background input policy, and public SDK contracts remain unchanged; zero new npm dependencies were added.
- Version metadata (`package.json`, `src/shared/version.ts`) and baked site fallback (`cloudflare/site/public/index.html`) are coordinated.
- Local candidate verification is recorded in [WORKLOG](WORKLOG.md). Publication and all 17 release assets require cross-platform PR/main CI and post-tag verification.
