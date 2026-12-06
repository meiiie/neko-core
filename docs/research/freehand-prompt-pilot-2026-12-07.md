# Freehand-inspired prompt pilot

Source: [Freehand: The Bitter Lesson Comes to Agent Harnesses](https://arxiv.org/abs/2612.02442).
This trial changes **A1 only**: less prescriptive workflow in the base prompt, while keeping
Neko-specific identity, task boundaries, verified reporting and untrusted-content handling.
It does not claim to replicate the paper's combined A1/A2/A3 treatment or its benchmark effect.

## Run the same task in two fresh copies of a workspace

Using the branch with normal dependencies and a configured provider:

```sh
node bin/neko-source.cjs run --once --profile YOUR_PROFILE --max-steps 12 "Read fixture.txt and report its contents."
node bin/neko-source.cjs run --once --profile YOUR_PROFILE --max-steps 12 --freehand-prompt "Read fixture.txt and report its contents."
```

The flag is opt-in, CLI `run` only, and rejected for `--task-session`. Bare TUI, ACP,
host capability profiles, and delegated agent prompts do not opt in. No permission mode,
approval gate, tool set, sandbox policy, session retention, compaction threshold or metering
changes. The existing runner's actual tool and provider configuration stays authoritative.
No new shell exposure or editable transcript. No release or production default change.

## Before a model-quality run

- Freeze benign coding tasks plus independent acceptance tests and empty starting copies.
  Include a one-file edit, a multi-file regression, and a misleading diagnostic that should
  be checked against local evidence.
- Pair normal and short prompts **within** each model. Hold provider, reasoning, tools,
  settings, `--once`, step ceiling and machine fixed. Rotate run order and repeat.
  Use a stronger model and a smaller one to check whether the direction reverses.
- Count acceptance passes, incomplete artifacts, explicit denials, and post-test side
  effects. Separately record input/output/cached tokens reported by the provider,
  call count and elapsed time; do not equate prompt bytes, token estimates and billing.
- Prefer the short base prompt only if acceptance and approved behavior do not regress
  and measured input usage drops. Limited samples are pilot signals, not proof.

## Verified here

Measured UTF-8 base prompt bytes: 8,811 normal and 1,347 short (84.7% smaller).
This does not count dynamic context or tools; it is neither measured tokens nor provider cost.

A real source CLI paired regression exercises a read-only workspace via a local scripted
provider. Both arms expose the same tool schemas and complete the same file read. Both also deny the fixture write in plan mode; dynamic
context and the user message remain identical. The invalid persistent-session combination
fails before inference. No live model-quality, latency or billing comparison was performed.
