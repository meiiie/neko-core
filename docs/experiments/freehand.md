# Freehand-inspired terminal mode (experimental)

This is an opt-in adaptation of [Freehand: The Bitter Lesson Comes to Agent Harnesses](https://arxiv.org/abs/2612.02442), not a reproduction or a replacement for Neko's default workflow.

| CLI flag on `neko run` | Change |
|---|---|
| `--freehand-prompt` | A1: shorter base prompt; regular tools and authority. |
| `--freehand-shell` | A1+A2: foreground Bash is the only model tool; the host retains the work and timeout ceilings. |
| `--freehand` | A1+A2 with an A3 adaptation: optional working-context reduction and a host meter. |

The two shell modes require `sandbox: true`, `sandbox_network: false`, `allow_dangerous_bash: false` and a tool-capable Anthropic or OpenAI-compatible profile. Configure and verify the existing OS sandbox before attempting shell work. They are local, single-shot and text-only; not for ACP/TUI, task sessions, vision, `--loop` or `--yolo`. They do not launch MCP or the browser bridge and do not run automatic Dream. Existing tool approval, sandbox, exact-file, workspace trust and validation gates still apply. In particular, plan mode does not gain shell mutation rights and an exact-file task can restrict Bash to approved validators or leave it unavailable entirely. Do not disable a guard to get the flag to run.

```sh
neko run --once --freehand-shell "Analyze these local logs and write a reproducible summary."
neko run --once --freehand "Summarize the local regression logs and validate the output."
```

## A3: a projection, not an editable transcript

On a successful Bash action the model can suggest `context_keep` (2–32 recent successful Bash results) with an optional bounded `context_note`. The next model request can omit older successful output bodies, retaining their exit status and tool-call IDs. Failures, user corrections, system messages and the Agent's canonical in-memory history are preserved. Increasing retention restores eligible recent output. A model can also send
`context_pin` with up to four previously visible success numbers to preserve or
restore specific older outputs; `[]` clears it. For example,
`{ "command": ":", "context_keep": 2, "context_pin": [1] }` keeps success #1
plus the last two successful outputs, if the command is permitted and succeeds.
The meter lists up to the latest eight success numbers and their original
character sizes. Numbers are local to the run, not session or provider IDs. A note is ephemeral model-authored data, not authority, proof or a saved memory; historical note arguments are removed from the provider projection. Failed/rejected tools do not apply curation. Bash cannot overwrite Neko's transcript or acquire new rights through a context option.

The host reports estimated projected context, steps, elapsed time and cumulative provider-reported input/output/cache counts. It does not guess dollar cost or claim a billing figure. In A3, the host stops before the estimated safety limit instead of silently rewriting history through automatic in-run compaction. These adaptations intentionally differ from the paper's mutable native-message file and acceptance of model-chosen arbitrary timeouts. They preserve enforceable host constraints.

## Evidence and next gate

A prior isolated GLM-5.4 Coding Plan pilot used three synthetic terminal fixtures (TSV aggregation, Python interval union, log filtering), one run per configuration. Original/A1/A1+A2 passed 1/3, 3/3, 3/3 and consumed 99,793, 74,848, 51,687 provider-reported input tokens, respectively. Total elapsed time was about 136, 173, 156 seconds. The local tool baseline exposed eight tools, not the full production tool catalog. That pilot did **not** test A3, this integrated CLI, the paper's official benchmarks, or per-task billing.

The paper's strongest signal is not “always remove tools”: gains depend on model capability and task horizon. Next, choose non-security local tasks with independent verifiers, include long tasks where prunable output accumulates, pre-register the keep/drop rule, rotate execution order, and run multiple blinded replicates. Track correctness, denied/misrouted calls, context/cache/total tokens, runtime and recovery. Keep the normal workflow until the experiments justify a switch.
