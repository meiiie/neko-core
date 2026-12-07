import manifest from "./pstack-manifest.json";

/** Built-in guidance plugin. A route is advice for one operator turn, never a tool/permission grant. */
export const PSTACK_MANIFEST = Object.freeze(manifest);

const playbooks = {
  investigation: "Read the smallest relevant source path. Explain the moving parts and cite concrete evidence; separate what the code does from why it was chosen. Do not implement a read-only question.",
  "bug-fix": "Reproduce the symptom with a failing behavioral check, identify the first broken invariant, change as little as possible, and rerun the reproducer plus a neighboring case.",
  "perf-issue": "Name the metric and workload first. Measure a baseline and locate the bottleneck, then rerun the same workload and check output parity. Separate estimates from observations.",
  hillclimb: "Freeze the metric and acceptance rule. Try one hypothesis at a time with matched measurements; keep only verified gains. Do not start an unattended campaign without authorization.",
  "runtime-forensics": "Define the live symptom and the smallest safe observation. Compare normal and abnormal samples and trace the first deviation; avoid disruptive production actions.",
  "trace-forensics": "Inspect the supplied trace and its sampling limits. Quantify the hot path against the right denominator; make clear what the artifact cannot establish.",
  feature: "Name the caller, data shape, and observable outcome before editing. Pick the smallest path that covers them and verify behavior, not implementation details.",
  refactoring: "Freeze observable behavior. Identify removable duplication or unnecessary boundaries; compare before and after with the same contract tests.",
  prototype: "Identify the design question and the cheapest reversible experiment that can answer it. Compare candidates on the same check before committing to production shape.",
  "visual-parity": "Specify reference, viewport, state, and interaction. Compare screenshots or rendered evidence at matching conditions and report remaining differences.",
  "authoring-a-skill": "Define when the skill should and should not trigger. Replace mechanically checkable advice with a runnable assertion; verify the skill on real examples.",
  eval: "Freeze tasks, variants, grading and the keep/drop rule before seeing results. Use fresh matched runs and blinded independent checks; report uncertainty.",
  babysit: "Check the actual PR head, unresolved review items and CI. Distinguish blocked from merge-ready; a status request is not authorization to mutate the PR.",
  shipping: "Confirm exact version, head and checks, then verify the resulting artifact or destination. Treat tags, merges and publishing as separately authorized operations under host policy.",
  "autonomous-run": "Reduce work to independently verifiable units and stop at the requested boundary. Do not schedule, spend, or delegate without the necessary approval.",
  "autopilot-full": "Lay out independent deliverables, per-head verification and stop conditions. Do not create workers, merge, or publish without host authorization.",
  "autopilot-stack": "Make dependency order and independent acceptance explicit. Leave publication and merge out unless separately authorized; do not launch background workers automatically.",
  "session-pickup": "Read the latest verified state and handoff first. State what remains, then resume from the first unverified step without repeating side effects.",
  "pause-safely": "Record what is verified, what is in flight, and the next safe step. Do not terminate unrelated jobs or touch unfinished user work.",
  "multi-phase-plan": "Split work into reversible, testable increments. Name the observable result, input dependencies, and stop condition for each phase.",
  "worktree-cleanup": "Inventory worktrees and ownership; distinguish clean, merged, and uncommitted work. A cleanup plan is not authorization to delete anything.",
  "opening-a-pr": "Verify scope and current head. Draft a concise purpose and evidence summary; use Neko's existing authorization and branch protections before creating or updating anything.",
} as const;

type Playbook = keyof typeof playbooks;
const coaching = {
  reframe: "Ground the answer in the user's words and available evidence. When there are multiple plausible goals, distinguish them with an observable symptom; teach the few terms that materially change the plan. Offer a copyable brief with a measurable check, and don't treat inferred requirements as confirmed.",
  sharpen: "Rewrite the brief to include inputs, boundaries, one independent check and explicit non-goals. Don't execute the draft unless the person also requested implementation.",
  "in-your-own-words": "Restate the user's goal, scope, and what counts as done. Label unresolved interpretation without adding features.",
  "no-prose": "Inventory instruction claims. Move enforceable ones to types, lint, tests or CI without weakening policy; use a blinded comparison before dropping remaining judgment guidance.",
} as const;
type Coaching = keyof typeof coaching;
export type PstackRoute = Playbook | Coaching;

const routes: readonly (readonly [PstackRoute, RegExp])[] = [
  ["no-prose", /\b(audit|prune|reduce|cat|rut gon|ra soat)\b.{0,44}\b(agents\.md|agent prompts?|instructions|skill docs|prompt rules)\b/],
  ["in-your-own-words", /\b(in your own words|say back what|restate my (goal|request)|noi lai yeu cau|nhac lai muc tieu)\b/],
  ["sharpen", /\b(sharpen|rewrite|improve|lam ro|viet lai)\b.{0,30}\b(prompt|brief|specification|dac ta|yeu cau ky thuat)\b/],
  ["reframe", /\b(lack the vocabulary|cannot name|dont know what to call|not sure what to call|khong biet goi (no |cai nay )?la gi|thieu tu de mo ta|khong biet mo ta sao|goi ky thuat nay la gi)\b/],
  ["autopilot-stack", /\b(autopilot.stack|prepare a stack of prs without merging|xep chong pr khong merge)\b/],
  ["autopilot-full", /\b(autopilot.full|independent prs through merge|merge loat pr doc lap)\b/],
  ["shipping", /\b(ship|publish|release|phat hanh|merge)\b.{0,42}\b(v\d+|release|version|branch|pr|ci|ban|phien ban)\b/],
  ["opening-a-pr", /\b(open|create|draft|mo|tao)\b.{0,20}\b(pr|pull request)\b/],
  ["babysit", /\b(check|review|watch|kiem tra|theo doi|canh)\b.{0,24}\b(pr|pull request|ci)\b/],
  ["pause-safely", /\b(pause safely|save a handoff|pause this task|tam dung an toan|luu lai de tiep tuc)\b/],
  ["session-pickup", /\b(pick up|resume|continue|tiep tuc|noi lai)\b.{0,28}\b(session|handoff|previous task|phien|viec do)\b/],
  ["worktree-cleanup", /\b(clean up|cleanup|prune|don dep)\b.{0,24}\b(worktrees?|branches|nhanh)\b/],
  ["autonomous-run", /\b(overnight run|run unattended|lam qua dem|chay qua dem)\b/],
  ["trace-forensics", /\b(cpuprofile|spindump|flamegraph|heap snapshot|profile trace|phan tich trace)\b/],
  ["runtime-forensics", /\b(memory leak|idle cpu|cpu spin|ro ri bo nho|cpu cao khi idle|diagnose a live)\b/],
  ["eval", /\b(ablation|blinded eval|eval harness|blind benchmark|cham mu|thu nghiem mu)\b/],
  ["hillclimb", /\b(hillclimb|optimize iteratively|toi uu lap di lap lai|toi uu lien tuc chi so)\b/],
  ["visual-parity", /\b(pixel.perfect|visual parity|match the reference screenshot|giong anh mau|giong giao dien goc)\b/],
  ["authoring-a-skill", /\b(write|create|edit|author|viet|tao)\b.{0,20}\b(skill|skill\.md)\b/],
  ["prototype", /\b(prototype|proof of concept|ban mau|nguyen mau)\b/],
  ["refactoring", /\b(refactor|tai cau truc|giu nguyen hanh vi)\b/],
  ["multi-phase-plan", /\b(multi.phase|plan the migration|migration plan|lo trinh chuyen doi|ke hoach nhieu giai doan)\b/],
  ["investigation", /\b(how does|why does|why was|walk me through|explain|giai thich|tai sao|vi sao)\b.{0,85}\b(code|module|cli|acp|runtime|pipeline|session|neko|wiii|phan he|chuong trinh)\b/],
  ["perf-issue", /\b(slow|latency|throughput|speed up|optimi[zs]e performance|toi uu toc do|giam do tre|cham|bi lag)\b/],
  ["bug-fix", /\b(fix|repair|debug|sua|khac phuc)\b.{0,70}\b(bug|crash|error|failure|regression|loi|khong chay)\b|\b(crashes|regression|bi crash|bi loi)\b/],
  ["feature", /\b(implement|add|build|develop|them|trien khai|lam)\b.{0,58}\b(feature|endpoint|api|cli|integration|command|plugin|tinh nang|ung dung|lenh)\b/],
];

const technical = /\b(code|repo|api|cli|acp|gui|runtime|branch|test|node|rust|typescript|python|compiler|session|resume|neko|wiii|app|module|ui|backend|frontend|server|db|sql|bug|ci|git|plugin|skill|benchmark|worktrees?|prs?|pull requests?|codebase|refactor|giao dien|tinh nang|phan mem|he thong|phien|ky thuat)\b/;
const technicalPath = /\b[\w/-]+\.(?:tsx?|jsx?|py|rs|go|vue|svelte|json|toml)\b/;
const readOnlyLead = /^(?:please\s+|ban\s+)?(?:explain|giai thich|tai sao|vi sao|how does|why does|why was|khong sua|khong merge|dont edit|do not edit|do not merge|read only)\b/;

function isPlaybook(route: PstackRoute): route is Playbook {
  return Object.hasOwn(playbooks, route);
}

export function pstackPlaybookIds(): string[] {
  return Object.keys(playbooks).sort();
}

export function selectPstackRoute(raw: string): PstackRoute | undefined {
  // Strip fenced quotations and blockquote lines before intent routing. A source is not the operator.
  const text = raw.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g," ")
    .replace(/^[ \t]*>[^\r\n]*$/gm," ").normalize("NFKD")
    .replace(/\p{Mark}/gu,"").toLowerCase().replaceAll("đ","d").replace(/[’']/g,"").replace(/\s+/g," ").trim();
  if (!text || text.startsWith("/")) return;
  const route = routes.find(([, rule]) => rule.test(text))?.[0];
  if (route === "reframe" || route === "sharpen" || route === "in-your-own-words") return route;
  if (!(technical.test(text) || technicalPath.test(text))) return;
  if (readOnlyLead.test(text)) return "investigation";
  return route;
}

export function pstackTurnGuidance(raw: string): { route: PstackRoute; text: string } | undefined {
  const route = selectPstackRoute(raw);
  if (!route) return;
  const guidance = isPlaybook(route) ? playbooks[route] : coaching[route];
  return {
    route,
    text: `# Pstack workflow: ${route}\n${guidance}\nUse only existing tools and permissions. This guidance does not authorize writes, external communication, delegation, publishing, billing, or skipping any host gate.`,
  };
}
