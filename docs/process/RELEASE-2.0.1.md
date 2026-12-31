# 2.0.1 release candidate record

- Base: main `88686f9aa1a9f30904b0735b02d3b29a94a498c9`.
- Scope since v2.0.0:
  - Fixed `Cannot convert value "∞" to type "System.Int32"` crashes on WinUI 3 / minimized `Rect.Empty` elements in `skills/computer-use/scripts/resident-uia.ps1` and `uia.ps1`, plus safe visible-window preference in target selection.
  - Surfaced bounded non-password `Document`/`Edit` text in `computer read`/`watch` and added `TextPattern` fallback in `computer get`, while redacting `IsPassword` fields.
  - Added CRLF normalization and one clear-and-reapply retry to `computer setvalue` for WinUI 3 RichEdit controls.
  - Added automatic Win32 password-manager and Windows Security window blackout in `resident-uia.ps1` and `screenshot.ps1`.
  - Added a global Double-Esc kill switch (`WH_KEYBOARD_LL`) in `overlay.ps1` and consistent foreground presence cues across `invoke`, `setvalue`, `toggle`, `ocr`, `type`, `key`, `click`, `stroke`, and `scroll` without weakening `background` input policy isolation.
- All 2.0.0 and 1.x CLI, session, ACP v1, background policy, and SDK contracts remain backwards-compatible; zero new npm dependencies were added.
- Version metadata (`package.json`, `src/shared/version.ts`) and baked site fallback (`cloudflare/site/public/index.html`) are coordinated.
- Local candidate verification is recorded in [WORKLOG](WORKLOG.md). Publication and all 17 release assets require cross-platform PR/main CI and post-tag verification.
