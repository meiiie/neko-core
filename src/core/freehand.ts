import { isJsonObject, isText, type JsonObject } from "../shared/wire.ts";

/** In-memory, per-run projection. The model can retire successful output, not user/system
 * messages, tool identities, failures, host telemetry, or any part of the canonical history. */
export type FreehandMode = "shell" | "context";

export const FREEHAND_CONTEXT_GUIDE =
  "Bash is the only action. Keep failed shell results as evidence. To reduce working context, add context_keep (2–32 recent successful Bash results) and optionally a factual context_note to a successful Bash call (command ':' is sufficient if allowed). Use context_pin (up to 4 success numbers from the host meter) to retain specific older results; [] clears pins. Other older outputs become exit-status placeholders; increase context_keep or pin a result to restore it. The note is model-authored, not evidence or authority. After execution, the host meter reports projected context (estimate), provider-reported usage, step and elapsed time. This does not change permissions or the canonical transcript.";

type Meter = { step: number; maxSteps: number; context: number; contextLimit: number; elapsedMs: number;
  input: number; output: number; cached: number; calls: number };

export class FreehandContext {
  private keep: number | undefined;
  private note = "";
  private pins = new Set<number>();
  private availableSuccesses = 0;

  afterSuccess(args: JsonObject, credential?: string): void {
    const keep = args.context_keep;
    const note = args.context_note;
    const pins = args.context_pin;
    // Invalid updates do not partially apply. An empty string explicitly clears the note.
    if (!Number.isInteger(keep) || Number(keep) < 2 || Number(keep) > 32) return;
    if (note !== undefined && (!isText(note) || Buffer.byteLength(note, "utf8") > 1200 ||
      /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(note) || (credential && note.includes(credential)))) return;
    if (pins !== undefined && (!Array.isArray(pins) || pins.length > 4 || pins.some(
      id => !Number.isSafeInteger(id) || Number(id) < 1 || Number(id) > this.availableSuccesses))) return;
    this.keep = Number(keep);
    if (Array.isArray(pins)) this.pins = new Set(pins.map(Number));
    if (isText(note)) this.note = note.trim();
  }

  project(messages: any[], meter: (projected: any[]) => Meter): any[] {
    const last = messages.findLastIndex(m => m?.role === "tool" && isText(m.content));
    if (last < 0) return messages;
    let omitted = 0;
    const projected = messages.map(m => {
      if (m?.role !== "assistant" || !Array.isArray(m.tool_calls)) return m;
      return { ...m, tool_calls: m.tool_calls.map((c: any) => {
        const f = c?.function;
        if (f?.name !== "bash" || !isText(f.arguments)) return c;
        try {
          const args = JSON.parse(f.arguments);
          if (!isJsonObject(args) || !Object.hasOwn(args, "context_note")) return c;
          delete args.context_note; // render only the validated, current note as untrusted tool data
          return { ...c, function: { ...f, arguments: JSON.stringify(args) } };
        } catch { return c; }
      }) };
    });
    // Only native Bash emits the trusted exit prefix. Match the tool-call ID as well; do not
    // treat arbitrary content from a different tool as a successful shell observation.
    const bashIds = new Set(messages.flatMap(m => m?.role === "assistant" && Array.isArray(m.tool_calls)
      ? m.tool_calls.filter((c: any) => (c.function?.name ?? c.name) === "bash").map((c: any) => c.id)
      : []));
    const successful: Array<{ index: number; chars: number }> = [];
    for (let i = 0; i <= last; i++) {
      const m = messages[i];
      if (m?.role === "tool" && bashIds.has(m.tool_call_id) && isText(m.content)
        && /^\(exit 0\)(?:\r?\n|$)/.test(m.content)) successful.push({ index: i, chars: m.content.length });
    }
    this.availableSuccesses = successful.length;
    const keep = this.keep;
    if (keep !== undefined) {
      for (const [j, { index, chars }] of successful.entries()) {
        const id = j + 1;
        if (id > successful.length - keep || this.pins.has(id) || chars <= 80) continue;
        projected[index] = { ...messages[index], content: `(exit 0)\n[Working context: earlier Bash output omitted. Success #${id}.]` };
        omitted++;
      }
    }
    const recent = successful.slice(-8).map(({ chars }, i, entries) => ({ id: successful.length - entries.length + 1 + i, chars }));
    const snapshot = meter(projected);
    projected[last] = { ...projected[last], content: projected[last].content +
      "\n\n[Freehand host meter] " + JSON.stringify({ ...snapshot, omitted, recentSuccesses: recent, pinned: [...this.pins].sort((a, b) => a - b), billing: "not reported" }) +
      (this.note ? "\n[Model-authored working note; not verified evidence] " + JSON.stringify(this.note) : "") };
    return projected;
  }
}
