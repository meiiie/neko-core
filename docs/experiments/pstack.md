# Neko's built-in Pstack workflow adapter

Sources: [Lauren Tan's Pstack 0.15.51](https://github.com/cursor/plugins/tree/ab87fbc2134ca71833bfb23e44ac4cb398960053/pstack),
especially [Poteto Mode](https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/pstack/skills/poteto-mode/SKILL.md)
and [Reframe](https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/pstack/skills/reframe/SKILL.md).
Neko's guidance is a native adaptation, not a runtime installation of the Cursor plugin.

## Use it without commands

In this branch, on supported human turns, Pstack is enabled by default. Write normally:

- “Neko mở phiên lớn bị chậm, đo ở đâu?” selects performance: baseline, bottleneck and matched verification.
- “Tôi thiếu từ để mô tả vấn đề” selects Reframe: clarify alternatives and give a brief with an observable check.
- “Sửa lỗi CLI bị crash khi Ctrl+C” selects a behavioral reproducer and root-cause fix.

`neko plugins` is optional and only reports plugin status. To turn this guidance off, add
`"pstack_enabled": false` to your user config (or set `NEKO_PSTACK_ENABLED=0`).
The CLI, terminal chat and standard ACP path use the same deterministic router.

## Design and compatibility

- The manifest indexes all 22 upstream playbooks, 60 skills, two agent definitions and one automation
  family. All 22 playbooks have local guidance; direct natural-language Reframe, Sharpen, playback and
  instruction audits are also available. The 60 upstream skill entries are an inventory, **not** 60
  installed executable skills.
- One matched workflow is added to the current turn only; no matching playbook means no Pstack text.
  The router ignores fenced quotes and blockquotes, and is not invoked by delegated/benchmark turns,
  exclusive ACP hosts, no-tools turns, existing exact-file turns or the Bash-only Freehand profiles.
  This is shallow intent routing; it does not claim to understand arbitrary prose.
- Upstream principles are represented in native guidance: narrow the problem and prefer the smallest
  shape, choose explicit data boundaries, compare alternatives cheaply, preserve invariants, split
  tricky operations into independently checkable units, measure against a baseline, and replace
  repeated instructions with enforcement where feasible.
- No upstream executable files or automation are imported. The vendor-specific UI toolkit,
  background workers, model choice, review services, bots and automated shipping do not run from
  this adapter. A workflow text block does not extend tool availability or authority. Existing Neko
  permission, provider, task and approval policies still apply.
- This replaces the abandoned slash-command PR #120. A1 prompt-only tests can use
  `NEKO_PSTACK_ENABLED=0` for both arms if comparing against the original pre-plugin baseline.
