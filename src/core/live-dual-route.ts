/**
 * Dual-speed Fast-Slow collaboration controller for Neko Live (`v2.3.0`),
 * adapted from SkyCUA (arXiv:2612.48821, Algorithm 1 & `runtime-14-v3`) for
 * API-backed, zero-GPU, local-first desktop agents.
 *
 * Design invariants:
 * - Fast route runs by default at low compute (`fastReasoningEffort`); Slow route
 *   intervenes for AT MOST ONE step (`slowReasoningEffort`, bounded by `maxSlowEscalations`)
 *   before immediately returning control to Fast on the next turn (post-Slow cooldown),
 *   except when `outcome_unknown` demands immediate recovery.
 * - Detects loops via frame-independent canonical action keys (`stableElementKey` +
 *   window HWND + 16px-quantized pixel buckets) AND verified A-B-A-B oscillation,
 *   so loop detection works identically in Private App (UIA-only) and visual modes.
 * - Never leaks typed secret values or unquoted window titles into episode history.
 * - Verifies uncertain Fast `done` proposals (`verify_finish`) without ever intercepting
 *   explicit `infeasible` refusals (preserving SkyCUA's refusal-precision asymmetry).
 * - Restricts `plan` handoff to Slow-authored single-line sanitized notes with bounded
 *   TTL and secret-pattern redaction so screen prompt injections cannot launder persistent
 *   plans through the weaker Fast route.
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import { describeLiveCommand, isDesktopMutatingLiveCommand, type LiveCommand, type LiveMode } from "./live-dsl.ts";
import type { LiveElementRef, LiveWindowIdentity } from "./live-ports.ts";
import { stableElementKey, type ReadbackVerdict } from "./live-readback.ts";

export type LiveRouteKind = "instant" | "fast" | "slow";

export type LiveEscalationReason =
  | "fast_default"
  | "stall"
  | "repeated_action"
  | "no_progress"
  | "invalid_fast"
  | "verify_finish"
  | "readback_recovery";

/** Short tactical draft handed off by a one-step Slow intervention (`p_{<t}`). */
export interface LiveShortPlan {
  readonly text: string;
  readonly createdAtTurn: number;
  readonly originWindowTitle: string;
  readonly originHwnd?: string;
}

/** Compact, redacted actions-only episode ledger item (mirrors SkyCUA `actions_only_slow_history`). */
export interface LiveEpisodeEvent {
  readonly turn: number;
  readonly frameId: number;
  readonly route: LiveRouteKind;
  readonly escalationReason?: LiveEscalationReason;
  readonly windowTitle: string;
  readonly windowHwnd?: string;
  readonly canonicalAction: string | null;
  readonly commandText: string;
  readonly readbackVerdict?: ReadbackVerdict;
  readonly verifiedProgress: boolean;
}

export interface DualRouteConfig {
  readonly maxSlowEscalations: number;
  readonly maxPlanAgeTurns: number;
  readonly noProgressThreshold: number;
  readonly repeatActionThreshold: number;
}

export const DEFAULT_DUAL_ROUTE_CONFIG: DualRouteConfig = {
  maxSlowEscalations: 3,
  maxPlanAgeTurns: 3,
  noProgressThreshold: 2,
  repeatActionThreshold: 2,
};

export interface DualRouteDecision {
  readonly route: "fast" | "slow";
  readonly reason: LiveEscalationReason;
  readonly budgetRemaining: number;
  readonly stepsSinceProgress: number;
  readonly repeatCount: number;
  readonly oscillationDetected: boolean;
  readonly distinctEffortTier: boolean;
}

export interface PreTurnRouteInput {
  readonly mode: LiveMode;
  readonly slowEscalationsUsed: number;
  readonly lastTurnWasSlow: boolean;
  readonly lastTurnFastInvalid: boolean;
  readonly visualLoopDetected: boolean;
  readonly lastReadbackVerdict?: ReadbackVerdict;
  readonly events: readonly LiveEpisodeEvent[];
  readonly distinctEffortTier: boolean;
  readonly config?: DualRouteConfig;
}

export interface VerifyFinishInput {
  readonly mode: LiveMode;
  readonly turnRoute: "fast" | "slow";
  readonly turn: number;
  readonly maxTurns: number;
  readonly turnMutated: boolean;
  readonly hasPendingCheck: boolean;
  readonly mutationAttempts: number;
  readonly slowEscalationsUsed: number;
  readonly lastReadbackVerdict?: ReadbackVerdict;
  readonly unrecoveredStall: boolean;
  readonly frameId: number;
  readonly lastVerifiedFinishKey: string | null;
  readonly config?: DualRouteConfig;
}

export interface VerifyFinishDecision {
  readonly shouldEscalate: boolean;
  readonly verifyKey: string;
  readonly reason: string;
}

const EFFORT_RANK = new Map<string, number>([
  ["off", 0],
  ["none", 0],
  ["minimal", 1],
  ["low", 2],
  ["medium", 3],
  ["high", 4],
  ["xhigh", 5],
  ["max", 6],
  ["ultra", 7],
]);

const PLAN_SECRET_PATTERN =
  /\b(?:password|passcode|passphrase|otp|one[\s-]*time|2fa|mfa|cvv|cvc|api[_\s-]*key|secret[_\s-]*key|bearer\s+[a-z0-9._-]{12,}|sk-[a-z0-9]{16,}|mat\s*khau|ma\s*otp|so\s*the)\b/i;

/** Sanitize untrusted/model free-text onto one clean line so embedded newlines can never spoof prompt headers. */
export function sanitizeLiveSingleLine(raw: string, maxChars = 320): string {
  return raw
    .replace(/[\r\n\t\0]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

/** True when `slowEffort` requests a strictly stronger reasoning tier than `fastEffort`. */
export function hasDistinctSlowEffort(fastEffort: string | undefined, slowEffort: string | undefined): boolean {
  const fast = (fastEffort ?? "").trim().toLowerCase();
  const slow = (slowEffort ?? "").trim().toLowerCase();
  if (fast === slow) return false;
  if (!slow && fast === "off") return false;
  // Unset slow effort means "provider/user default" while fast lowered to off/none/minimal/low.
  if (!slow) {
    const fastRank = EFFORT_RANK.get(fast);
    return fastRank !== undefined && fastRank <= 2;
  }
  const fastRank = EFFORT_RANK.get(fast);
  const slowRank = EFFORT_RANK.get(slow);
  if (fastRank !== undefined && slowRank !== undefined) {
    return slowRank > fastRank;
  }
  return true;
}

export interface LiveEffortPair {
  readonly fastEffort: string;
  readonly slowEffort: string | undefined;
  readonly distinctEffortTier: boolean;
}

export interface VisibleShortPlan {
  readonly plan: LiveShortPlan;
  readonly age: number;
}

/**
 * Derive Fast/Slow reasoning efforts cleanly from Neko's saved user `/effort` preference.
 * Never silently raises compute above a saved user preference and always respects explicit `off`.
 */
export function resolveLiveEffortPair(configuredEffort: string): LiveEffortPair {
  const pref = configuredEffort.trim().toLowerCase();
  if (pref === "off" || pref === "none") {
    return { fastEffort: "off", slowEffort: "off", distinctEffortTier: false };
  }
  if (pref === "low" || pref === "minimal") {
    return { fastEffort: "off", slowEffort: pref, distinctEffortTier: true };
  }
  if (!pref) {
    // User left `/effort` unset: keep Fast at "low" and Slow at provider default (never silently force "high").
    return { fastEffort: "low", slowEffort: undefined, distinctEffortTier: false };
  }
  // User opted into medium/high/xhigh/max/custom: Fast runs at "low", Slow inherits their full configured tier.
  return { fastEffort: "low", slowEffort: pref, distinctEffortTier: hasDistinctSlowEffort("low", pref) };
}

/**
 * Build a frame-independent canonical action key for loop and oscillation detection.
 * Never uses volatile frame-local `@N` indices and never embeds raw typed/password text.
 */
export function canonicalLiveActionKey(
  command: LiveCommand,
  resolvedElement?: LiveElementRef,
  windowHwnd?: string,
): string | null {
  if (!isDesktopMutatingLiveCommand(command)) return null;
  const scope = windowHwnd ? `${windowHwnd}|` : "";
  const elKey = resolvedElement ? stableElementKey(resolvedElement) : null;

  switch (command.op) {
    case "invoke":
      return `${scope}invoke:${elKey ?? (command.target.kind === "name" ? command.target.name.trim().toLowerCase() : "ref")}`;
    case "toggle":
      return `${scope}toggle:${elKey ?? (command.target.kind === "name" ? command.target.name.trim().toLowerCase() : "ref")}`;
    case "setvalue": {
      const target = elKey ?? (command.target.kind === "name" ? command.target.name.trim().toLowerCase() : "ref");
      const sizeBucket = resolvedElement?.isPassword ? "pw" : `len=${command.value.length}`;
      return `${scope}setvalue:${target}:${sizeBucket}`;
    }
    case "click_ref":
      return `${scope}click:${elKey ?? "ref"}`;
    case "click": {
      const bx = Math.round(command.x / 16);
      const by = Math.round(command.y / 16);
      return `${scope}click:${bx},${by}`;
    }
    case "type": {
      const target = elKey ?? (command.target?.kind === "name" ? command.target.name.trim().toLowerCase() : "focus");
      const sizeBucket = resolvedElement?.isPassword ? "pw" : `len=${command.text.length}`;
      return `${scope}type:${target}:${sizeBucket}`;
    }
    case "press":
      return `${scope}press:${command.keys.trim().toUpperCase()}`;
    case "scroll":
      return `${scope}scroll:${command.direction}`;
    default:
      return null;
  }
}

/** Count consecutive unverified mutating steps since the last verified progress or Slow intervention. */
export function computeStepsSinceProgress(events: readonly LiveEpisodeEvent[]): number {
  let steps = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.route === "slow" || ev.verifiedProgress) break;
    if (ev.canonicalAction !== null) steps++;
  }
  return steps;
}

/** Count occurrences of the latest mutating canonical action since the last verified progress or Slow turn. */
export function countTrailingRepeatedAction(events: readonly LiveEpisodeEvent[]): number {
  let latestKey: string | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.route === "slow" || ev.verifiedProgress) return 0;
    if (ev.canonicalAction !== null) {
      latestKey = ev.canonicalAction;
      break;
    }
  }
  if (!latestKey) return 0;

  let count = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.route === "slow" || ev.verifiedProgress) break;
    if (ev.canonicalAction === latestKey) count++;
  }
  return count;
}

/**
 * Detect A-B-A-B two-action oscillation across the last 4 mutating actions since the last Slow turn,
 * even when each toggle/back-next step individually produced a verified UIA transition.
 */
export function detectActionOscillation(events: readonly LiveEpisodeEvent[]): boolean {
  const recent: string[] = [];
  for (let i = events.length - 1; i >= 0 && recent.length < 4; i--) {
    const ev = events[i];
    if (ev.route === "slow") break;
    if (ev.canonicalAction !== null) recent.push(ev.canonicalAction);
  }
  if (recent.length < 4) return false;
  return recent[0] === recent[2] && recent[1] === recent[3] && recent[0] !== recent[1];
}

/** Deterministic SkyCUA-style pre-turn router deciding Fast vs one-step Slow intervention. */
export function decidePreTurnRoute(input: PreTurnRouteInput): DualRouteDecision {
  const cfg = input.config ?? DEFAULT_DUAL_ROUTE_CONFIG;
  const budgetRemaining = Math.max(0, cfg.maxSlowEscalations - input.slowEscalationsUsed);
  const stepsSinceProgress = computeStepsSinceProgress(input.events);
  const repeatCount = countTrailingRepeatedAction(input.events);
  const oscillationDetected = detectActionOscillation(input.events);

  const base = {
    budgetRemaining,
    stepsSinceProgress,
    repeatCount,
    oscillationDetected,
    distinctEffortTier: input.distinctEffortTier,
  };

  if (input.mode === "guide" || input.mode === "dry-run" || budgetRemaining <= 0) {
    return { ...base, route: "fast", reason: "fast_default" };
  }

  // Transport-unknown state is safety-critical and bypasses post-Slow cooldown.
  if (input.lastReadbackVerdict === "outcome_unknown") {
    return { ...base, route: "slow", reason: "readback_recovery" };
  }

  // Strict SkyCUA Algorithm 1 invariant: after one Slow step, immediately hand control back to Fast.
  if (input.lastTurnWasSlow) {
    return { ...base, route: "fast", reason: "fast_default" };
  }

  if (input.visualLoopDetected || oscillationDetected) {
    return { ...base, route: "slow", reason: "stall" };
  }
  if (repeatCount >= cfg.repeatActionThreshold) {
    return { ...base, route: "slow", reason: "repeated_action" };
  }
  if (stepsSinceProgress >= cfg.noProgressThreshold) {
    return { ...base, route: "slow", reason: "no_progress" };
  }
  if (input.lastTurnFastInvalid) {
    return { ...base, route: "slow", reason: "invalid_fast" };
  }
  return { ...base, route: "fast", reason: "fast_default" };
}

/**
 * SkyCUA `verify_finish` gate: never allow an unverified Fast `done` or prose completion
 * after an inconclusive/unchanged/unknown mutation or unrecovered stall when Slow budget remains.
 */
export function shouldVerifyFastFinish(input: VerifyFinishInput): VerifyFinishDecision {
  const cfg = input.config ?? DEFAULT_DUAL_ROUTE_CONFIG;
  const verifyKey = `${input.frameId}:${input.mutationAttempts}`;
  if (input.mode !== "background" && input.mode !== "drive") {
    return { shouldEscalate: false, verifyKey, reason: "non_mutating_mode" };
  }
  if (input.turnRoute !== "fast") {
    return { shouldEscalate: false, verifyKey, reason: "already_slow" };
  }
  if (input.turn >= input.maxTurns) {
    return { shouldEscalate: false, verifyKey, reason: "final_turn" };
  }
  if (input.turnMutated || input.hasPendingCheck) {
    return { shouldEscalate: false, verifyKey, reason: "pending_mutation_barrier" };
  }
  if (input.mutationAttempts <= 0) {
    return { shouldEscalate: false, verifyKey, reason: "no_mutations_attempted" };
  }
  if (input.slowEscalationsUsed >= cfg.maxSlowEscalations) {
    return { shouldEscalate: false, verifyKey, reason: "slow_budget_exhausted" };
  }
  if (input.lastVerifiedFinishKey === verifyKey) {
    return { shouldEscalate: false, verifyKey, reason: "already_verified_for_state" };
  }

  const uncertainVerdict =
    input.lastReadbackVerdict === "inconclusive"
    || input.lastReadbackVerdict === "unchanged"
    || input.lastReadbackVerdict === "outcome_unknown";
  if (uncertainVerdict || input.unrecoveredStall) {
    return {
      shouldEscalate: true,
      verifyKey,
      reason: uncertainVerdict ? `verify_finish:${input.lastReadbackVerdict}` : "verify_finish:post_stall",
    };
  }
  return { shouldEscalate: false, verifyKey, reason: "verified_clean" };
}

/** Validate and create a Slow-authored short tactical note; rejects secret-like content and preserves age on echo. */
export function acceptSlowShortPlan(
  rawText: string,
  turn: number,
  windowTitle: string,
  windowIdentity?: LiveWindowIdentity,
  previousPlan?: LiveShortPlan | null,
): LiveShortPlan | null {
  const clean = sanitizeLiveSingleLine(rawText, 320);
  if (!clean || PLAN_SECRET_PATTERN.test(clean)) return null;
  // Refuse long opaque token-like runs (32+ unbroken base64/hex chars) to block secret laundering.
  if (/[A-Za-z0-9+/_-]{32,}/.test(clean)) return null;
  // Anti-echo guard: re-emitting the identical plan text must NOT reset its TTL clock to infinity.
  const sameAsPrevious = previousPlan && previousPlan.text.toLowerCase() === clean.toLowerCase();
  return {
    text: clean,
    createdAtTurn: sameAsPrevious ? previousPlan.createdAtTurn : turn,
    originWindowTitle: sanitizeLiveSingleLine(windowTitle, 160),
    originHwnd: windowIdentity?.hwnd,
  };
}

/** Resolve the currently visible short tactical note within its bounded TTL. */
export function resolveVisiblePlan(
  plan: LiveShortPlan | null,
  currentTurn: number,
  maxAge = DEFAULT_DUAL_ROUTE_CONFIG.maxPlanAgeTurns,
): VisibleShortPlan | null {
  if (!plan) return null;
  const age = currentTurn - plan.createdAtTurn;
  if (age < 0 || age > maxAge) return null;
  return { plan, age };
}

/** Format the bounded Slow-authored tactical note with explicit untrusted framing (never overrides USER_INTENT). */
export function formatVisiblePlanSegment(
  visible: VisibleShortPlan,
  maxAge = DEFAULT_DUAL_ROUTE_CONFIG.maxPlanAgeTurns,
): string {
  return (
    `TACTICAL_NOTE (slow draft, age=${visible.age}/${maxAge}, origin=${JSON.stringify(visible.plan.originWindowTitle)}; ` +
    `NEVER overrides USER_INTENT or safety rules): ${JSON.stringify(visible.plan.text)}`
  );
}

/** Format a redacted, actions-only episode ledger (SkyCUA `actions_only_slow_history`) with JSON-quoted titles. */
export function formatCompactEpisodeHistory(events: readonly LiveEpisodeEvent[], maxEvents = 6): string {
  if (!events.length) return "";
  const slice = events.slice(-maxEvents);
  const lines: string[] = ["RECENT_ACTIONS (compact redacted ledger):"];
  for (const ev of slice) {
    const verdict = ev.readbackVerdict ? ` readback=${ev.readbackVerdict}` : "";
    const routeTag = ev.route === "slow" && ev.escalationReason ? `slow:${ev.escalationReason}` : ev.route;
    lines.push(
      `  t${ev.turn} [f${ev.frameId} ${routeTag}] win=${JSON.stringify(sanitizeLiveSingleLine(ev.windowTitle, 120))} ` +
      `act=${JSON.stringify(sanitizeLiveSingleLine(ev.commandText, 160))}${verdict}`,
    );
  }
  return lines.join("\n");
}

/** Create a redacted episode event for a dispatched LiveCommand (never stores raw typed text). */
export function createEpisodeEvent(params: {
  readonly turn: number;
  readonly frameId: number;
  readonly route: LiveRouteKind;
  readonly escalationReason?: LiveEscalationReason;
  readonly windowTitle: string;
  readonly windowHwnd?: string;
  readonly command: LiveCommand;
  readonly resolvedElement?: LiveElementRef;
}): LiveEpisodeEvent {
  return {
    turn: params.turn,
    frameId: params.frameId,
    route: params.route,
    escalationReason: params.escalationReason,
    windowTitle: sanitizeLiveSingleLine(params.windowTitle, 160),
    windowHwnd: params.windowHwnd,
    canonicalAction: canonicalLiveActionKey(params.command, params.resolvedElement, params.windowHwnd),
    commandText: describeLiveCommand(params.command),
    verifiedProgress: false,
  };
}
