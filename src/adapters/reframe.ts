/** A deliberate operator command, never a lexical skill or an instruction copied from a source. */
export function isReframeRequest(rawUserText: string): boolean {
  return /^\s*\/reframe(?=\s|$)/i.test(rawUserText);
}

export const REFRAME_TOOL_NAMES = Object.freeze(["ls", "glob", "search", "read_file", "web_search", "web_fetch"] as const);

export const REFRAME_TURN_GUIDE = [
  "# /reframe: read-only design coaching",
  "Help the person find the vocabulary that makes their actual goal easier to specify. Answer in their language; keep the original expert terms next to plain-language definitions.",
  "Ground your reading in the user's own description and relevant source files, not just summaries. Do not implement, change files, or launch actions. Use public research queries only; never send private source or secrets to a search service.",
  "If multiple problems fit, separate two or three plausible interpretations. For each, say what observable symptom would distinguish it. Explain which interpretation you favor and what remains unknown.",
  "Select the smallest set of terms that materially changes the design. For each, connect the term to their evidence and show a concrete request they could reuse. Link a real reference only after verifying the exact use; do not invent citations. If browsing is unavailable, separate local evidence from unverified references.",
  "When useful, borrow a solution from a neighboring field and state where the analogy breaks. Surface an overlooked constraint, then rewrite the request as a copyable brief with a measurable acceptance check and an explicit non-goal.",
  "If neither the user nor the visible project gives enough context, ask one focused question instead of inventing requirements.",
].join("\n");
