import manifest from "./pstack-manifest.json";

/** Portable Neko interpretations of the pinned upstream skill catalog. Only this static text can
 * become a model observation. Original Cursor prompts, binaries and hooks are never executed. */
const guides = {
  architect: "Draw the caller-facing types, state transitions and ownership first. Sketch a caller and fixture before building internals; reject shapes that need contradictory flags.",
  arena: "Name competing designs and apply the same artifact or rubric to each. Do the comparison locally unless independent runs were authorized. Keep the simplest parts that pass the common check.",
  "automate-me": "Find a repeated human workflow from authorized examples. Separate preferences, inputs, triggers and approval gates. Draft the skill; do not create a scheduler or new authorization.",
  "benchmark-checklist": "Pin command, build, workload, inputs, hardware, warmup and sample size. Check actual useful work and failures. Compare like for like against the baseline, label wall time vs estimates, and report spread.",
  "blast-radius": "Trace real callers, data boundaries, configuration and platform behaviors. Identify the premise that makes the change safe and add a narrow differential check that could falsify it.",
  bro: "Restate the last result in the user's language and plain terms. Keep decisions, units, evidence and uncertainty. Prefer one concrete example to jargon.",
  correct: "Group repeated mistakes by cause. For each, choose the earliest reliable enforcement point: data shape, parser, lint, CI, or behavioral test. Keep prose for judgment that cannot be automated.",
  "create-formal-verification-skill": "Choose one important invariant that tests cannot reliably exercise. State the abstraction and failure model, choose a supported checker, and produce a small rerunnable witness or counterexample. Do not claim a proof beyond that model.",
  "create-verification-skill": "Document a real user journey, trusted test fixture, observable result and deterministic rerun. Reuse the project's existing harness; avoid installing or sending data without approval.",
  "figure-it-out": "Make the desired artifact and its acceptance observable. Separate unknowns from decisions, test the cheapest discriminating experiment, and derive a small verifiable playbook.",
  how: "Trace the actual entry point, data path and output. Explain who owns each stage and show a concrete example, linking the relevant implementation.",
  "in-your-own-words": "Restate the person's goal, important limits and definition of done without inventing additional scope. Label the single most important ambiguous detail.",
  interrogate: "Try to falsify the claim with adversarial but benign cases: edge inputs, stale assumptions and failure paths. Rank only supported findings; compare reviewers only when the operator authorized them.",
  ketchup: "Report what's changed since the person's last verified checkpoint, what remains, and which decision they can make now. Distinguish confirmed, pending and unknown.",
  "ketchup-video": "Outline a short update using before/after evidence and readable captions. Provide text alternatives; render or share only via already allowed media workflows.",
  "maintain-formal-verification-skill": "Identify changes to code covered by the model, replay the existing checker, and separate proof-model drift from a product counterexample. Keep the check narrow and reproducible.",
  "maintain-verification-skill": "Compare the current feature map with real screens and fixtures. Re-run representative end-to-end checks, distinguish stale assertions from defects, and limit edits to verified changes.",
  "make-bot-ui": "Draft a local mock UI with a visible owner, consent, confirmation and action status. Use non-secret mock events; do not create webhooks, transmit credentials or expose a new service.",
  "no-comments": "Look for comments that restate the code or preserve stale workarounds. Prefer a name, type or test where it proves the same thing; keep why, provenance and non-obvious constraints.",
  "no-prose": "Inventory rules by evidence and enforcement. Move mechanical claims into runnable checks; evaluate surviving text with pre-registered blinded comparisons before removing it.",
  "poteto-help": "Choose the smallest useful Pstack workflow for this request. Briefly explain why and give a natural-language prompt the operator can reuse; don't require another command.",
  "poteto-mode": "Name the smallest outcome and its check. Choose one appropriate playbook, use the existing tools within the operator's scope, and finish with what was verified and what was not.",
  "principle-attack-the-premise": "After repeated fixes fail the same gate, state the shared assumption and isolate a test that can disprove it before making another edit.",
  "principle-boundary-discipline": "Validate at the I/O boundary and convert to trusted internal data. Give domain code narrow interfaces, and reject unsupported inputs before side effects.",
  "principle-build-the-lever": "For repetitive or hard-to-review work, build the smallest reusable check or script the next maintainer can rerun. Keep it inside the existing tool policy.",
  "principle-encode-lessons-in-structure": "Convert repeated guidance to an invariant, type, test, lint or CI check. Leave a note only for judgment those mechanisms can't express.",
  "principle-exhaust-the-design-space": "Prototype distinct contenders under the same task and quality bar. Pick after seeing their tradeoffs, not because one is the first idea.",
  "principle-experience-first": "Describe the user's action and friction first. Choose the smaller design that improves that exact journey, then verify by driving it.",
  "principle-explain-the-number": "Before reporting a metric, say what workload the number represents, what limited it, and what you ruled out. Avoid converting a proxy to a production claim.",
  "principle-fix-root-causes": "Reproduce the issue. Follow state backwards to the first wrong outcome; repair that invariant rather than hiding a downstream symptom.",
  "principle-foundational-thinking": "Choose the data identities, boundaries and collaborators before coding control flow. Prefer foundations that make invalid state difficult to express.",
  "principle-guard-the-context-window": "Read the narrowest relevant slice, retain key evidence and summarize bulk. Avoid unnecessary model/tool turns or delegating only to save context.",
  "principle-laziness-protocol": "Favor removal, reuse and simple direct code. Add an abstraction only if a real caller or invariant earns it.",
  "principle-make-operations-idempotent": "Make a repeated operation converge to the same state. Verify retry, partial completion and crash recovery against duplicate side effects.",
  "principle-migrate-callers-then-delete-legacy-apis": "Inventory callers and migrate them in a safe sequence. Remove an internal legacy API only after all callers and parity checks are covered; preserve external compatibility.",
  "principle-minimize-reader-load": "Trace one important behavior as a new maintainer. Reduce indirect decisions, duplicate wrappers and hidden state without removing necessary boundaries.",
  "principle-model-the-domain": "Use domain state and named transitions to make rules visible. Replace parallel flag combinations with data that represents valid cases.",
  "principle-never-block-on-the-human": "Proceed on safe reversible details already authorized. Ask only about real choices, irreversible actions or scope and approval gaps.",
  "principle-outcome-oriented-execution": "Design backward from verified outcomes, and checkpoint each real advance. Do not keep a temporary intermediate solely because it was easy to build.",
  "principle-prove-it-works": "Run or inspect the real artifact and compare against an independent criterion. Declare what was not tested; compilation alone does not prove behavior.",
  "principle-redesign-from-first-principles": "Ask what architecture fits the established requirements if designed today, then compare that shape with the smallest safe migration.",
  "principle-separate-before-serializing-shared-state": "Remove avoidable shared writes first. If coordination is intrinsic, identify the single owner, serialized boundary and failure contract.",
  "principle-sequence-verifiable-units": "Split a change into increments with an observable check each. Preserve a workable baseline and put dependent increments after prerequisites.",
  "principle-subtract-before-you-add": "Remove confirmed dead branches, duplicate rule checks or unnecessary intermediate steps before adding the new behavior.",
  "principle-test-behavior-not-implementation": "Assert the externally observable contract and representative failure path. Avoid pinning helper order or implementation details unless that order is the contract.",
  "principle-type-system-discipline": "Use precise domain types, distinct semantic IDs and exhaustive variants. Parse untrusted values once at entry and avoid unchecked casts.",
  recall: "Use only authorized saved context and actual current state. Reconstruct the current goal, evidence and next unverified step; do not reveal private notes.",
  reflect: "Turn a verified lesson into one candidate improvement, with example and regression check. Do not silently edit skills or persistent rules.",
  reframe: "Start with the human's wording and actual evidence. Contrast plausible meanings and the signal that separates them, teach the useful vocabulary, then offer a measurable draft. Do not overwork a short request.",
  "setup-pstack": "Report the installed plugin and active provider settings. If the user wants a change, describe which setting it affects; never switch providers, credentials or roles silently.",
  sharpen: "Rewrite a vague task into a compact brief with concrete inputs, constraints, independent acceptance and a non-goal. A draft request is not permission to implement.",
  "show-me-your-work": "Keep a compact record of decisions, evidence and outcomes using already allowed local artifacts. Don't include secrets or share snapshots without authorization.",
  statechart: "Identify states, transitions, invalid moves and asserted properties from the real model. Run an approved checker if available; distinguish evidence, assumptions and missing coverage.",
  swarm: "Divide only independent work with explicit ownership. Without authorization for delegation, produce the split and execute within current scope; integrate evidence before concluding.",
  tdd: "Write a behavioral test that fails for the reported reason. Make the narrow fix and prove the same test passes, then check a nearby edge case.",
  teach: "Build an explanation in steps: example, mechanism, why it was designed this way, then a quick check for understanding. Cite actual evidence for the rationale.",
  "technical-writing": "Pick one audience and purpose. Lead with the action or result, use precise active sentences, keep examples runnable, and label prerequisites and limits.",
  "typescript-best-practices": "Keep types precise at boundaries. Prefer discriminated unions, typed parsers and exhaustive checks to implicit any, unchecked assertions or ambiguous flags.",
  unslop: "Remove filler and false confidence. Replace broad praise or abstractions with the actor, action, evidence and key limitation.",
  why: "Look for verified historical evidence about the choice, not just current code. Cite the commit or decision when available; clearly label inferred motives.",
} as const;

const boundary = "Follow the operator's scope and the host's existing permissions. This guide never authorizes new tools, external communication, automations, models, spend, delegation, publish, or changes to credentials or policy.";

export function pstackSkillIds(): string[] {
  return Object.keys(guides).sort();
}

export function pstackSkill(name: string): string | null {
  const id = name.replace(/^pstack\//,"");
  if (!Object.hasOwn(guides, id)) return null;
  // SAFETY: own-property membership in this closed string dictionary was checked above.
  return `Pstack ${id}, adapted for Neko (upstream ${manifest.version}).\n${guides[id as keyof typeof guides]}\n${boundary}`;
}

/** Explicit natural-language skill request; quotation, embedded sources and unknown names don't match. */
export function requestedPstackSkill(raw: string): string | undefined {
  const request = /^\s*(?:(?:bạn|could you|can you)\s+)?(?:(?:please|thử|hãy|vui lòng)\s+)?(?:use|apply|dùng|sử dụng|áp dụng)\s+(?:skill\s+)?pstack[ /:]+([a-z][a-z0-9-]*)(?=\s|[,.!?](?:\s|$)|$)/iu.exec(raw);
  const id = request?.[1]?.toLowerCase();
  return id && Object.hasOwn(guides,id) ? `pstack/${id}` : undefined;
}

export const pstackSupports = {
  investigation:"how", feature:"architect", eval:"benchmark-checklist", "bug-fix":"tdd", "perf-issue":"benchmark-checklist",
  hillclimb:"benchmark-checklist", "runtime-forensics":"principle-fix-root-causes", "trace-forensics":"principle-explain-the-number",
  "authoring-a-skill":"create-verification-skill", refactoring:"principle-test-behavior-not-implementation", prototype:"principle-exhaust-the-design-space",
  "visual-parity":"principle-experience-first", babysit:"blast-radius", shipping:"principle-prove-it-works", "opening-a-pr":"technical-writing",
  "autonomous-run":"show-me-your-work", "autopilot-stack":"principle-sequence-verifiable-units", "autopilot-full":"swarm",
  "session-pickup":"recall", "pause-safely":"show-me-your-work", "multi-phase-plan":"figure-it-out", "worktree-cleanup":"principle-outcome-oriented-execution",
  reframe:"reframe", sharpen:"sharpen", "in-your-own-words":"in-your-own-words", "no-prose":"no-prose",
} as const;
