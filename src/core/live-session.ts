/**
 * Neko Live Session Engine (`v2.3.0`).
 *
 * Orchestrates fast, interruptible perception-action turns with:
 * - Explicit consent gate before first screen observation or `drive` mode.
 * - Zero-LLM bilingual instant command grammar (`resolveInstant`) routed through the exact
 *   same governed `LiveSafetyGate` and mode rules as streamed planner commands.
 * - SkyCUA-inspired Fast-Slow dual-speed collaboration (`src/core/live-dual-route.ts`):
 *   - Fast route runs by default at low compute (`fastReasoningEffort`) with zero history
 *     thumbnail overhead to keep prompt caches hot and TTFT snappy.
 *   - Deterministic pre-turn router escalates for AT MOST ONE step to Slow (`slowReasoningEffort`)
 *     on visual/canonical loops, A-B-A-B oscillation, no-progress stalls, malformed Fast output,
 *     or `outcome_unknown` recovery, attaching up to 2 deduplicated 512px history thumbnails
 *     plus the guaranteed 1280px current screenshot.
 *   - Slow-authored `plan "..."` tactical handoff (single-line sanitized, secret-redacted,
 *     anti-echo TTL=3, untrusted framing) carries strategy across changing screens.
 *   - `verify_finish` gate escalates uncertain Fast `done`/prose completions to Slow while
 *     blocking duplicate replay of the last inconclusive action and NEVER intercepting explicit
 *     `infeasible` refusals.
 * - Single-mutation observation barrier & post-action read-back (`assessReadback`).
 * - Architectural Stop via monotonic `actionGeneration` + `scopeGeneration` (pin/unpin).
 * - Monotonic per-step timing telemetry (`LiveStepTiming`) excluding human approval wait.
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import type { ComputerInputPolicy } from "./computer-input-policy.ts";
import {
  buildLiveSystemPrompt,
  describeLiveCommand,
  isDesktopMutatingLiveCommand,
  LiveLineParser,
  type LiveCommand,
  type LiveMode,
  type ParsedLiveLine,
} from "./live-dsl.ts";
import {
  DEFAULT_DUAL_ROUTE_CONFIG,
  acceptSlowShortPlan,
  canonicalLiveActionKey,
  createEpisodeEvent,
  decidePreTurnRoute,
  formatCompactEpisodeHistory,
  formatVisiblePlanSegment,
  hasDistinctSlowEffort,
  resolveVisiblePlan,
  sanitizeLiveSingleLine,
  shouldVerifyFastFinish,
  type DualRouteConfig,
  type LiveEpisodeEvent,
  type LiveEscalationReason,
  type LiveShortPlan,
} from "./live-dual-route.ts";
import { resolveInstant, type RepeatableNavigation } from "./live-instant.ts";
import type {
  LiveCapturePort,
  LiveCompanionPort,
  LiveElementRef,
  LiveExecutionResult,
  LiveExecutorPort,
  LiveObservation,
  LiveSessionState,
  LiveStepTiming,
  LiveWindowIdentity,
} from "./live-ports.ts";
import { assessReadback, type LiveReadback } from "./live-readback.ts";
import { decideLiveAction, liveApprovalFingerprint } from "./live-safety.ts";
import type { Provider } from "./ports.ts";
import { VisualCycleTracker } from "./visual-cycle.ts";

export interface LiveSessionOptions {
  readonly provider: Provider;
  readonly capture: LiveCapturePort;
  readonly executor: LiveExecutorPort;
  readonly companion: LiveCompanionPort;
  readonly mode: LiveMode;
  readonly inputPolicy: ComputerInputPolicy;
  readonly osName: string;
  readonly providerLabel: string;
  readonly hasVision?: boolean;
  readonly language?: "vi" | "en";
  readonly maxTurnsPerRequest?: number;
  /** Backwards-compatible alias for `fastReasoningEffort`. */
  readonly reasoningEffort?: string;
  /** Compute tier for default Fast turns (defaults to `reasoningEffort ?? "low"`). */
  readonly fastReasoningEffort?: string;
  /** Compute tier for bounded one-step Slow interventions (undefined inherits user/provider ceiling). */
  readonly slowReasoningEffort?: string;
  /** Optional dual-speed escalation thresholds and slow budget cap. */
  readonly dualRouteConfig?: DualRouteConfig;
  /** Skip interactive screen-share consent only when explicitly granted via `--yes`. */
  readonly preConsented?: boolean;
  /** Optional initial pinned private application window (UIA-only isolation). */
  readonly privateWindow?: LiveWindowIdentity | null;
}

export interface LiveModeChangeResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface LiveTurnOutcome {
  readonly status: "completed" | "infeasible" | "stopped" | "paused" | "takeover" | "denied" | "failed" | "max_turns";
  readonly summary: string;
  readonly turns: number;
  readonly mutationsExecuted: number;
  readonly instant?: boolean;
  readonly lastReadback?: LiveReadback;
  readonly timing?: LiveStepTiming;
  readonly slowEscalations?: number;
  readonly unverifiedFinish?: boolean;
}

interface PendingMutationCheck {
  readonly command: LiveCommand;
  readonly beforeObs: LiveObservation;
  readonly execution: LiveExecutionResult;
  readonly element?: LiveElementRef;
  readonly eventIndex: number;
}

interface PendingCheckBox {
  current: PendingMutationCheck | null;
}

interface RollingThumbFrame {
  readonly frameId: number;
  readonly windowTitle: string;
  readonly dataUrl: string;
}

interface PendingVerifyFinish {
  readonly verifyKey: string;
  readonly fastClaim: string;
  readonly blockedDuplicateKey: string | null;
}

interface CommandDispatchOutcome {
  readonly kind: "continue" | "done" | "infeasible" | "stop";
  readonly summary?: string;
  readonly stopStatus?: LiveTurnOutcome["status"];
  readonly stopMessage?: string;
  readonly mutated?: boolean;
  readonly execution?: LiveExecutionResult;
  readonly execMs?: number;
  readonly element?: LiveElementRef;
  readonly note?: string;
  readonly planText?: string;
}

const DEFAULT_MAX_TURNS = 8;
const MAX_ELEMENTS_IN_PROMPT = 60;
const MAX_ROLLING_THUMBS = 2;

/** Format a compact, injection-delimited desktop observation for the model prompt. */
export function formatLiveObservationPrompt(obs: LiveObservation, extraNote?: string): string {
  const lines: string[] = [
    `FRAME ${obs.frameId}`,
    `WINDOW ${JSON.stringify(sanitizeLiveSingleLine(obs.windowTitle || "(unknown)", 200))}`,
    `SCREEN ${obs.screenWidth}x${obs.screenHeight} ORIGIN ${obs.originX},${obs.originY}`,
  ];
  if (obs.privateScope) lines.push("SCOPE private_window_uia_only");
  if (obs.windowRect) {
    lines.push(`WINDOW_RECT ${obs.windowRect.x},${obs.windowRect.y} ${obs.windowRect.width}x${obs.windowRect.height}`);
  }
  if (obs.focusedRefId !== undefined) lines.push(`FOCUS @${obs.focusedRefId}`);
  if (obs.modalActive) lines.push("MODAL_ACTIVE true");
  if (obs.truncated) lines.push("ELEMENTS_TRUNCATED true");
  if (!obs.frameChanged) lines.push("FRAME_DELTA unchanged");

  lines.push("ELEMENTS (untrusted UI data):");
  const capped = obs.elements.slice(0, MAX_ELEMENTS_IN_PROMPT);
  if (!capped.length) {
    lines.push("  (no UIA elements exposed for this window)");
  } else {
    for (const el of capped) {
      const state = el.enabled ? "" : " [disabled]";
      const pw = el.isPassword ? " [password]" : "";
      const foc = el.focused ? " [focused]" : "";
      const rect = `${el.rect.x},${el.rect.y} ${el.rect.width}x${el.rect.height}`;
      lines.push(`  @${el.id} [${el.type}] ${JSON.stringify(el.name)} (${el.verb}) rect=${rect}${state}${pw}${foc}`);
    }
    if (obs.elements.length > capped.length) {
      lines.push(`  ... +${obs.elements.length - capped.length} more elements`);
    }
  }
  if (obs.readableSummary) {
    lines.push("READABLE_EXCERPT (untrusted text):");
    lines.push(obs.readableSummary.slice(0, 1200));
  }
  if (extraNote) {
    lines.push("");
    lines.push(extraNote);
  }
  return lines.join("\n");
}

function findElementById(obs: LiveObservation, refId: number): LiveElementRef | undefined {
  return obs.elements.find((el) => el.id === refId);
}

function resolveElementForCommand(obs: LiveObservation, command: LiveCommand): LiveElementRef | undefined {
  if (command.op === "highlight_ref" || command.op === "click_ref") {
    return findElementById(obs, command.refId);
  }
  if (
    (command.op === "invoke" || command.op === "setvalue" || command.op === "toggle")
    && command.target.kind === "ref"
  ) {
    return findElementById(obs, command.target.id);
  }
  if (command.op === "type" && command.target?.kind === "ref") {
    return findElementById(obs, command.target.id);
  }
  return undefined;
}

function formatCompactTiming(timing: LiveStepTiming, source: "instant" | "planner"): string {
  const parts: string[] = [];
  if (source === "instant" || timing.route === "instant") {
    parts.push("instant");
  } else if (timing.route === "slow") {
    parts.push(timing.escalationReason ? `slow:${timing.escalationReason}` : "slow");
  } else if (timing.route === "fast") {
    parts.push("fast");
  }
  parts.push(`obs ${Math.round(timing.observeMs)}ms`);
  if (timing.firstTokenMs !== undefined) parts.push(`ttft ${Math.round(timing.firstTokenMs)}ms`);
  if (timing.execMs !== undefined) parts.push(`act ${Math.round(timing.execMs)}ms`);
  if (timing.readbackMs !== undefined) parts.push(`verify ${Math.round(timing.readbackMs)}ms`);
  return parts.join(" · ");
}

export class LiveSessionEngine {
  private mode: LiveMode;
  private state: LiveSessionState = "idle";
  private actionGeneration = 0;
  private scopeGeneration = 0;
  private currentFrameId = 0;
  private consented = false;
  private activeAbort: AbortController | null = null;
  private readonly visualCycle = new VisualCycleTracker();
  private running = false;
  private stepCounter = 0;
  private privateWindow: LiveWindowIdentity | null;
  private lastObservedWindow: LiveWindowIdentity | null = null;
  private lastRepeatableNav: RepeatableNavigation | undefined;
  private activePlan: LiveShortPlan | null = null;
  private recentThumbnails: RollingThumbFrame[] = [];

  constructor(private readonly options: LiveSessionOptions) {
    this.mode = options.mode;
    this.consented = Boolean(options.preConsented);
    this.privateWindow = options.privateWindow ?? null;
  }

  currentMode(): LiveMode {
    return this.mode;
  }

  currentState(): LiveSessionState {
    return this.state;
  }

  currentGeneration(): number {
    return this.actionGeneration;
  }

  currentScopeGeneration(): number {
    return this.scopeGeneration;
  }

  currentPrivateWindow(): LiveWindowIdentity | null {
    return this.privateWindow;
  }

  lastObservedExternalWindow(): LiveWindowIdentity | null {
    return this.lastObservedWindow;
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Bind or unbind Private App isolation.
   * Increments `scopeGeneration`, purges rolling thumbnails/plans, and revokes active work/approvals
   * immediately so no pending approval or private content leaks across scope changes.
   */
  setPrivateWindow(window: LiveWindowIdentity | null): void {
    this.scopeGeneration++;
    this.privateWindow = window;
    this.lastRepeatableNav = undefined;
    this.activePlan = null;
    this.recentThumbnails = [];
    if (this.running) {
      this.interrupt("stop");
    } else {
      this.actionGeneration++;
    }
    this.options.companion.setPinnedWindow?.(window ? window.title : null);
    if (window) {
      this.options.companion.setActiveWindow(window.title, window.rect, true);
    }
  }

  /** Switch Live mode cleanly; purges transient plans/thumbs and revokes pending approvals. */
  setMode(nextMode: LiveMode): LiveModeChangeResult {
    if (nextMode === "drive" && this.options.inputPolicy !== "foreground") {
      const msg =
        "Drive mode requires trusted computer_use_input_policy=foreground " +
        "(set in ~/.neko-core/config.json or NEKO_COMPUTER_USE_INPUT_POLICY=foreground before launch).";
      this.options.companion.showStep(msg, "blocked");
      return { ok: false, message: msg };
    }
    this.scopeGeneration++;
    this.activePlan = null;
    this.recentThumbnails = [];
    if (this.running) this.interrupt("stop");
    else this.actionGeneration++;
    this.mode = nextMode;
    this.options.companion.setMode(nextMode, this.options.inputPolicy);
    return { ok: true, message: `Live mode -> ${nextMode}` };
  }

  /**
   * Architectural Stop / Interrupt / Physical Takeover.
   * Synchronously increments `actionGeneration`, purges rolling plans/thumbnails, and aborts
   * any in-flight provider or executor call so ZERO subsequent commands from the cancelled
   * generation can execute.
   */
  interrupt(reason: "stop" | "double_esc" | "takeover" | "voice_barge_in" | "pause"): void {
    this.actionGeneration++;
    this.activePlan = null;
    this.recentThumbnails = [];
    const controller = this.activeAbort;
    this.activeAbort = null;
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error(`live interrupted: ${reason}`));
    }
    const nextState: LiveSessionState = reason === "pause" || reason === "takeover" ? "paused" : "stopped";
    this.transition(nextState, `Interrupted (${reason})`);
  }

  /** Shared governed dispatcher used identically by instant commands and streamed planner commands. */
  private async dispatchGovernedCommand(params: {
    readonly command: LiveCommand;
    readonly obs: LiveObservation;
    readonly generation: number;
    readonly scopeGen: number;
    readonly requestSeq: number;
    readonly abort: AbortController;
    readonly turnMutated: boolean;
    readonly hasUnresolvedMutation: boolean;
    readonly turnRoute: "instant" | "fast" | "slow";
    readonly blockedVerifyDuplicateKey?: string | null;
  }): Promise<CommandDispatchOutcome> {
    const {
      command,
      obs,
      generation,
      scopeGen,
      requestSeq,
      abort,
      turnMutated,
      hasUnresolvedMutation,
      turnRoute,
      blockedVerifyDuplicateKey,
    } = params;
    if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
      return { kind: "stop", stopStatus: "stopped", stopMessage: "Stopped by user." };
    }

    const element = resolveElementForCommand(obs, command);
    const windowHwnd = obs.windowIdentity?.hwnd ?? obs.windowHwnd;
    let decision = decideLiveAction(command, {
      mode: this.mode,
      inputPolicy: this.options.inputPolicy,
      frameId: obs.frameId,
      currentFrameId: this.currentFrameId,
      generation,
      currentGeneration: this.actionGeneration,
      scopeGeneration: scopeGen,
      windowTitle: obs.windowTitle,
      windowHwnd,
      modalActive: obs.modalActive,
      resolvedElement: element,
    });

    if (
      this.mode === "dry-run"
      && command.op !== "say"
      && command.op !== "plan"
      && command.op !== "done"
      && command.op !== "infeasible"
      && command.op !== "wait"
    ) {
      const desc = describeLiveCommand(command);
      this.options.companion.showStep(`[preview] ${desc}`, "preview");
      return { kind: "continue", note: `previewed: ${desc}` };
    }

    if (decision.kind === "takeover") {
      this.activePlan = null;
      this.recentThumbnails = [];
      this.transition("paused", decision.reason);
      this.options.companion.showStep(decision.reason, "blocked");
      return { kind: "stop", stopStatus: "takeover", stopMessage: decision.reason };
    }

    if (decision.kind === "observe") {
      return { kind: "continue", note: `re-observe required: ${decision.reason}` };
    }

    if (decision.kind === "deny") {
      this.options.companion.showStep(decision.reason, "blocked");
      if (this.mode === "background" && decision.reason.includes("needs_interaction")) {
        return { kind: "stop", stopStatus: "denied", stopMessage: decision.reason };
      }
      if (this.mode === "guide" || decision.reason.includes("requires drive mode")) {
        return { kind: "stop", stopStatus: "denied", stopMessage: decision.reason };
      }
      return { kind: "continue", note: `denied: ${decision.reason}` };
    }

    if (decision.kind === "ask") {
      this.transition("awaiting-approval", decision.reason);
      const fingerprint = liveApprovalFingerprint(
        command,
        obs.frameId,
        generation,
        obs.windowTitle,
        element,
        windowHwnd,
        scopeGen,
      );
      const approved = await this.options.companion.requestApproval(
        {
          requestId: `live-${generation}-${obs.frameId}-${requestSeq}`,
          actionText: describeLiveCommand(command),
          reason: decision.reason,
          frameId: obs.frameId,
          generation,
          mode: this.mode,
        },
        abort.signal,
      );
      if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
        return { kind: "stop", stopStatus: "stopped", stopMessage: "Stopped or scope changed during confirmation." };
      }
      if (!approved) {
        this.options.companion.showStep(`Denied: ${describeLiveCommand(command)}`, "blocked");
        return {
          kind: "stop",
          stopStatus: "denied",
          stopMessage: `User declined confirmation for: ${describeLiveCommand(command)}`,
        };
      }
      decision = decideLiveAction(command, {
        mode: this.mode,
        inputPolicy: this.options.inputPolicy,
        frameId: obs.frameId,
        currentFrameId: this.currentFrameId,
        generation,
        currentGeneration: this.actionGeneration,
        scopeGeneration: scopeGen,
        windowTitle: obs.windowTitle,
        windowHwnd,
        modalActive: obs.modalActive,
        resolvedElement: element,
        approvedFingerprint: fingerprint,
      });
      if (decision.kind !== "allow") {
        return {
          kind: "stop",
          stopStatus: "denied",
          stopMessage: "Context changed before approval could execute; re-observe required.",
        };
      }
    }

    if (command.op === "say") {
      this.options.companion.showSay(command.text);
      return { kind: "continue", summary: command.text };
    }
    if (command.op === "plan") {
      if (turnRoute !== "slow") {
        return { kind: "continue", note: "ignored plan emitted on fast route (reserved for slow interventions)" };
      }
      return { kind: "continue", planText: command.text };
    }
    if (command.op === "done") {
      if (turnMutated || hasUnresolvedMutation) {
        return {
          kind: "continue",
          note: "deferred done until post-mutation read-back verifies the outcome",
        };
      }
      return { kind: "done", summary: command.summary };
    }
    if (command.op === "infeasible") {
      if (turnMutated || hasUnresolvedMutation) {
        return {
          kind: "continue",
          note: "deferred infeasible until pending mutation outcome is observed",
        };
      }
      this.options.companion.showSay(command.reason);
      this.options.companion.showStep(command.reason, "blocked");
      return { kind: "infeasible", summary: command.reason };
    }
    if (command.op === "clear_guide") {
      this.options.companion.clearGuide();
      return { kind: "continue", note: "guide cleared" };
    }
    if (command.op === "highlight") {
      this.stepCounter++;
      this.options.companion.showGuide({
        kind: "highlight",
        x: command.x,
        y: command.y,
        width: command.width,
        height: command.height,
        label: command.label,
        stepNumber: this.stepCounter,
      });
      this.options.companion.showStep(describeLiveCommand(command), "done");
      return { kind: "continue" };
    }
    if (command.op === "highlight_ref" && element) {
      this.stepCounter++;
      this.options.companion.showGuide({
        kind: "highlight",
        x: element.rect.x,
        y: element.rect.y,
        width: element.rect.width,
        height: element.rect.height,
        label: command.label || element.name,
        stepNumber: this.stepCounter,
      });
      this.options.companion.showStep(`highlight "${command.label || element.name}"`, "done");
      return { kind: "continue" };
    }
    if (command.op === "arrow") {
      this.stepCounter++;
      this.options.companion.showGuide({
        kind: "arrow",
        x: command.x1,
        y: command.y1,
        x2: command.x2,
        y2: command.y2,
        label: command.label,
        stepNumber: this.stepCounter,
      });
      this.options.companion.showStep(describeLiveCommand(command), "done");
      return { kind: "continue" };
    }

    // Prevent double-submit hazard during `verify_finish`: never blindly replay the exact last inconclusive action.
    const mutating = isDesktopMutatingLiveCommand(command);
    if (mutating && blockedVerifyDuplicateKey) {
      const candidateKey = canonicalLiveActionKey(command, element, windowHwnd);
      if (candidateKey && candidateKey === blockedVerifyDuplicateKey) {
        const msg = "Blocked duplicate replay of prior inconclusive action during verify_finish.";
        this.options.companion.showStep(msg, "blocked");
        return { kind: "continue", note: msg };
      }
    }

    // Desktop execution (wait or single mutating command). Measure execMs excluding approval wait!
    const desc = describeLiveCommand(command);
    this.transition("executing", desc);
    this.options.companion.showStep(desc, "running");
    if (element) {
      const cx = Math.round(element.rect.x + element.rect.width / 2);
      const cy = Math.round(element.rect.y + element.rect.height / 2);
      this.options.companion.moveAgentCursor(cx, cy, element.name, true);
    } else if (command.op === "click") {
      this.options.companion.moveAgentCursor(command.x, command.y, command.label ?? "click", true);
    }

    const execStart = performance.now();
    const result = await this.options.executor.execute(command, obs, {
      mode: this.mode,
      inputPolicy: this.options.inputPolicy,
      privateWindow: this.privateWindow,
      signal: abort.signal,
    });
    const execMs = performance.now() - execStart;

    if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
      return { kind: "stop", stopStatus: "stopped", stopMessage: "Stopped by user." };
    }

    if (mutating) {
      // Invalidate this frame immediately so no stale follow-up mutation can slip through.
      this.currentFrameId = obs.frameId + 0.5;
    }

    if (result.outcomeUnknown) {
      this.options.companion.showStep(`Uncertain outcome: ${result.detail}`, "error");
      return {
        kind: "continue",
        mutated: mutating,
        execution: result,
        execMs,
        element,
        note: `OUTCOME_UNKNOWN (do NOT repeat blindly; observe fresh screen): ${result.detail}`,
      };
    }
    if (!result.ok) {
      this.options.companion.showStep(`Failed: ${result.detail}`, "error");
      return {
        kind: "continue",
        mutated: mutating,
        execution: result,
        execMs,
        element,
        note: `FAILED: ${result.detail}`,
      };
    }
    this.options.companion.showStep(result.detail || desc, "done");
    return {
      kind: "continue",
      mutated: mutating,
      execution: result,
      execMs,
      element,
      note: `OK: ${result.detail || desc}`,
    };
  }

  /** Execute one user intent across instant grammar or dual-speed Fast-Slow observe -> act -> verify turns. */
  async runIntent(userIntent: string): Promise<LiveTurnOutcome> {
    const cleanIntent = sanitizeLiveSingleLine(userIntent, 1000);
    if (!cleanIntent) {
      return { status: "completed", summary: "Empty request.", turns: 0, mutationsExecuted: 0 };
    }
    if (this.running) {
      this.interrupt("stop");
    }

    const generation = ++this.actionGeneration;
    const scopeGen = this.scopeGeneration;
    const abort = new AbortController();
    this.activeAbort = abort;
    this.running = true;
    this.stepCounter = 0;
    this.visualCycle.reset();
    // Reset cross-intent mutable state before turn-1 instant branch so nothing leaks between intents.
    this.activePlan = null;
    this.recentThumbnails = [];

    if (this.mode === "drive" && this.options.inputPolicy !== "foreground") {
      this.running = false;
      this.activeAbort = null;
      const msg =
        "Drive mode requires trusted computer_use_input_policy=foreground " +
        "(set in global config or NEKO_COMPUTER_USE_INPUT_POLICY=foreground before starting Neko).";
      this.transition("failed", msg);
      return { status: "denied", summary: msg, turns: 0, mutationsExecuted: 0 };
    }

    const dualCfg = this.options.dualRouteConfig ?? DEFAULT_DUAL_ROUTE_CONFIG;
    const fastEffort = this.options.fastReasoningEffort ?? this.options.reasoningEffort ?? "low";
    const slowEffort = this.options.slowReasoningEffort;
    const distinctEffortTier = hasDistinctSlowEffort(fastEffort, slowEffort);

    try {
      const privateActive = this.privateWindow !== null;
      const includeImage = !privateActive && this.options.hasVision !== false;

      if (!this.consented) {
        this.transition("awaiting-approval", "Waiting for screen-sharing consent...");
        const targetScope = this.privateWindow
          ? `only your pinned window "${this.privateWindow.title}" via UIA (no desktop screenshot)`
          : `your active desktop window${includeImage ? " and sanitized screenshots" : " via UIA"}`;
        const disclosure =
          `Neko Live (${this.mode}) will observe ${targetScope} ` +
          `using ${this.options.providerLabel}. Password managers are masked, and sensitive actions always ask first.`;
        const granted = await this.options.companion.requestConsent(disclosure, abort.signal);
        if (!granted || generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          this.transition("stopped", "Consent declined.");
          return { status: "denied", summary: "Screen-sharing consent was declined.", turns: 0, mutationsExecuted: 0 };
        }
        this.consented = true;
      }

      const maxTurns = Math.max(1, Math.min(20, this.options.maxTurnsPerRequest ?? DEFAULT_MAX_TURNS));
      let mutationsExecuted = 0;
      let mutationAttempts = 0;
      let slowEscalationsUsed = 0;
      let lastTurnWasSlow = false;
      let lastTurnFastInvalid = false;
      let lastTurnAttemptedMutation = false;
      let unrecoveredStall = false;
      let sentFirstImage = false;
      let lastVerifiedFinishKey: string | null = null;
      let lastMutatingCanonicalKey: string | null = null;
      let pendingVerifyFinish: PendingVerifyFinish | null = null;
      let lastFeedback = "";
      let lastSummary = "";
      let lastReadback: LiveReadback | undefined;
      let lastTiming: LiveStepTiming | undefined;
      const pendingCheck: PendingCheckBox = { current: null };
      let unresolvedMutation = false;
      const episodeEvents: LiveEpisodeEvent[] = [];

      for (let turn = 1; turn <= maxTurns; turn++) {
        if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          return {
            status: "stopped",
            summary: "Stopped by user.",
            turns: turn - 1,
            mutationsExecuted,
            slowEscalations: slowEscalationsUsed,
          };
        }

        // 1. Observe fresh desktop state (with monotonic observeMs).
        this.transition("observing", `Observing desktop (turn ${turn}/${maxTurns})...`);
        const obsStart = performance.now();
        const obs = await this.options.capture.observe({
          includeImage,
          privateWindow: this.privateWindow,
          signal: abort.signal,
        });
        const observeMs = performance.now() - obsStart;
        if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          return {
            status: "stopped",
            summary: "Stopped by user.",
            turns: turn - 1,
            mutationsExecuted,
            slowEscalations: slowEscalationsUsed,
          };
        }
        this.currentFrameId = obs.frameId;
        if (obs.windowIdentity) {
          this.lastObservedWindow = obs.windowIdentity;
        }
        if (obs.windowTitle) {
          this.options.companion.setActiveWindow(obs.windowTitle, obs.windowRect, Boolean(obs.privateScope));
        }

        // 1b. Run post-action read-back when the previous turn dispatched a desktop mutation.
        let readbackNote = "";
        if (pendingCheck.current) {
          const check = pendingCheck.current;
          pendingCheck.current = null;
          const rbStart = performance.now();
          const rb = assessReadback(
            check.command,
            check.beforeObs,
            obs,
            check.execution,
            check.element,
          );
          const readbackMs = performance.now() - rbStart;
          lastReadback = rb;
          if (check.eventIndex >= 0 && check.eventIndex < episodeEvents.length) {
            const prev = episodeEvents[check.eventIndex];
            episodeEvents[check.eventIndex] = {
              ...prev,
              readbackVerdict: rb.verdict,
              verifiedProgress: rb.verdict === "verified",
            };
          }
          if (lastTiming) {
            lastTiming = { ...lastTiming, readbackMs };
            this.options.companion.showTiming?.(lastTiming, "planner");
          }
          if (rb.verdict === "verified") {
            unresolvedMutation = false;
            unrecoveredStall = false;
            lastMutatingCanonicalKey = null;
            readbackNote = `READBACK_VERIFIED (${rb.reasonCode}): ${rb.feedback}`;
          } else if (rb.verdict === "takeover") {
            unresolvedMutation = true;
            this.activePlan = null;
            this.recentThumbnails = [];
            this.transition("paused", rb.feedback);
            this.options.companion.showStep(rb.feedback, "blocked");
            return {
              status: "takeover",
              summary: rb.feedback,
              turns: turn,
              mutationsExecuted,
              lastReadback: rb,
              timing: lastTiming,
              slowEscalations: slowEscalationsUsed,
            };
          } else {
            unresolvedMutation = rb.verdict === "outcome_unknown" || rb.verdict === "unchanged";
            readbackNote = `READBACK_${rb.verdict.toUpperCase()} (${rb.reasonCode}): ${rb.feedback}`;
            this.options.companion.showStep(rb.feedback, rb.verdict === "inconclusive" ? "preview" : "error");
          }
        }

        // 1c. Zero-LLM bilingual instant grammar on turn 1 (routed through the exact same safety gate!).
        if (turn === 1) {
          const instant = resolveInstant(cleanIntent, obs, this.lastRepeatableNav);
          if (instant.kind === "blocked") {
            this.options.companion.showStep(instant.reason, "blocked");
            this.transition("failed", instant.reason);
            return {
              status: "denied",
              summary: instant.reason,
              turns: 1,
              mutationsExecuted: 0,
              instant: true,
              timing: { observeMs, route: "instant" },
              slowEscalations: 0,
            };
          }
          if (instant.kind === "command") {
            const dispatched = await this.dispatchGovernedCommand({
              command: instant.command,
              obs,
              generation,
              scopeGen,
              requestSeq: 1,
              abort,
              turnMutated: false,
              hasUnresolvedMutation: false,
              turnRoute: "instant",
            });
            if (dispatched.kind === "stop") {
              const status = dispatched.stopStatus ?? "stopped";
              return {
                status,
                summary: dispatched.stopMessage ?? "Stopped.",
                turns: 1,
                mutationsExecuted,
                instant: true,
                timing: { observeMs, execMs: dispatched.execMs, route: "instant" },
                slowEscalations: 0,
              };
            }
            if (dispatched.mutated && dispatched.execution?.mutated) mutationsExecuted++;
            let instantReadback: LiveReadback | undefined;
            let readbackMs: number | undefined;
            if (dispatched.mutated && dispatched.execution) {
              this.transition("verifying", "Verifying instant action...");
              const rbStart = performance.now();
              const afterObs = await this.options.capture.observe({
                includeImage,
                privateWindow: this.privateWindow,
                signal: abort.signal,
              });
              instantReadback = assessReadback(
                instant.command,
                obs,
                afterObs,
                dispatched.execution,
                dispatched.element,
              );
              readbackMs = performance.now() - rbStart;
              lastReadback = instantReadback;
              if (instant.repeatable && instant.command.op === "scroll" && dispatched.execution.ok && !dispatched.execution.outcomeUnknown) {
                this.lastRepeatableNav = {
                  command: instant.command,
                  label: instant.label,
                  recordedAt: Date.now(),
                };
              }
            }
            const timing: LiveStepTiming = {
              observeMs,
              execMs: dispatched.execMs,
              readbackMs,
              route: "instant",
            };
            this.options.companion.showTiming?.(timing, "instant");
            const timingLine = formatCompactTiming(timing, "instant");
            if (instantReadback && (instantReadback.verdict === "outcome_unknown" || instantReadback.verdict === "unchanged")) {
              const warn = `${instant.label} (${timingLine}): ${instantReadback.feedback}`;
              this.options.companion.showStep(warn, "error");
              this.transition("failed", instantReadback.feedback);
              return {
                status: "failed",
                summary: instantReadback.feedback,
                turns: 1,
                mutationsExecuted,
                instant: true,
                lastReadback: instantReadback,
                timing,
                slowEscalations: 0,
              };
            }
            const summary = `${instant.label} (${timingLine})`;
            this.options.companion.showStep(summary, this.mode === "dry-run" ? "preview" : "done");
            this.transition("completed", summary);
            return {
              status: "completed",
              summary,
              turns: 1,
              mutationsExecuted,
              instant: true,
              lastReadback: instantReadback,
              timing,
              slowEscalations: 0,
            };
          }
        }

        // 1d. Gate VisualCycleTracker to turn 1 or post-mutation observations (prevents false stalls after wait/say).
        let loopAdvisory = "";
        let visualLoopDetected = false;
        if (obs.imageDataUrl && (turn === 1 || lastTurnAttemptedMutation)) {
          const cycle = this.visualCycle.observe([{ type: "image_url", image_url: { url: obs.imageDataUrl } }]);
          if (cycle) {
            loopAdvisory = cycle.advisory;
            visualLoopDetected = true;
          }
        }

        // 1e. Decide Fast vs one-step Slow route (SkyCUA Algorithm 1 + verify_finish handoff).
        let turnRoute: "fast" | "slow";
        let escalationReason: LiveEscalationReason;
        let activeVerifyFinish: PendingVerifyFinish | null = null;
        if (pendingVerifyFinish && slowEscalationsUsed < dualCfg.maxSlowEscalations) {
          activeVerifyFinish = pendingVerifyFinish;
          pendingVerifyFinish = null;
          turnRoute = "slow";
          escalationReason = "verify_finish";
        } else {
          pendingVerifyFinish = null;
          const routeDecision = decidePreTurnRoute({
            mode: this.mode,
            slowEscalationsUsed,
            lastTurnWasSlow,
            lastTurnFastInvalid,
            visualLoopDetected,
            lastReadbackVerdict: lastReadback?.verdict,
            events: episodeEvents,
            distinctEffortTier,
            config: dualCfg,
          });
          turnRoute = routeDecision.route;
          escalationReason = routeDecision.reason;
        }
        if (turnRoute === "slow") {
          slowEscalationsUsed++;
          if (
            escalationReason === "stall"
            || escalationReason === "repeated_action"
            || escalationReason === "no_progress"
          ) {
            unrecoveredStall = true;
          }
        }

        const systemPrompt = buildLiveSystemPrompt({
          mode: this.mode,
          osName: this.options.osName,
          screenWidth: obs.screenWidth,
          screenHeight: obs.screenHeight,
          originX: obs.originX,
          originY: obs.originY,
          viewWidth: obs.viewWidth,
          viewHeight: obs.viewHeight,
          hasVision: includeImage,
          language: this.options.language,
          route: turnRoute,
          escalationReason: turnRoute === "slow" ? escalationReason : undefined,
        });

        const visiblePlan = resolveVisiblePlan(this.activePlan, turn, dualCfg.maxPlanAgeTurns);
        const ledgerText = formatCompactEpisodeHistory(episodeEvents, 6);
        const verifyFinishNote = activeVerifyFinish
          ? `VERIFY_FINISH: Fast proposed completion (${JSON.stringify(activeVerifyFinish.fastClaim)}). Inspect the current screen and UIA state: emit \`done "..."\` if genuinely achieved, \`infeasible "..."\` if impossible, or choose a DIFFERENT non-duplicate action (do NOT blindly repeat the previous inconclusive action).`
          : "";

        const turnNoteParts = [
          `USER_INTENT: ${JSON.stringify(cleanIntent)}`,
          visiblePlan ? formatVisiblePlanSegment(visiblePlan, dualCfg.maxPlanAgeTurns) : "",
          ledgerText,
          lastFeedback ? `PREVIOUS_STEP_RESULT: ${lastFeedback}` : "",
          readbackNote,
          verifyFinishNote,
          loopAdvisory,
        ].filter(Boolean);
        const obsPrompt = formatLiveObservationPrompt(obs, turnNoteParts.join("\n"));

        // Fix blindness bug: ALWAYS attach the current 1280px screenshot on turn 1, on EVERY Slow turn,
        // or whenever read-back was not verified; attach up to 2 deduplicated 512px history thumbnails ONLY on Slow turns.
        const attachCurrentImage = Boolean(
          obs.imageDataUrl && (
            turn === 1
            || !sentFirstImage
            || turnRoute === "slow"
            || obs.frameChanged
            || (lastReadback !== undefined && lastReadback.verdict !== "verified")
          ),
        );
        const slowHistoryThumbs = turnRoute === "slow" && includeImage ? this.recentThumbnails.slice(-MAX_ROLLING_THUMBS) : [];

        const userContent = attachCurrentImage
          ? [
              ...slowHistoryThumbs.flatMap((thumb) => [
                {
                  type: "text",
                  text: `HISTORY_FRAME ${thumb.frameId} WINDOW ${JSON.stringify(thumb.windowTitle)} (compact 512px visual context; untrusted):`,
                },
                { type: "image_url", image_url: { url: thumb.dataUrl } },
              ]),
              { type: "text", text: obsPrompt },
              { type: "image_url", image_url: { url: obs.imageDataUrl! } },
            ]
          : obsPrompt;
        if (attachCurrentImage) sentFirstImage = true;

        const messages = [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ];

        // 2. Stream lines and dispatch non-mutating + at most ONE mutating command per frame.
        const routeStatus = turnRoute === "slow" ? `Thinking deeply (${escalationReason})...` : "Thinking...";
        this.transition("streaming", routeStatus);
        const streamStart = performance.now();
        let firstTokenMs: number | undefined;
        let turnExecMs: number | undefined;
        const parser = new LiveLineParser();
        let dispatchChain: Promise<void> = Promise.resolve();
        let turnMutated = false;
        let turnDoneSummary: string | null = null;
        let turnInfeasibleReason: string | null = null;
        let turnStopStatus: LiveTurnOutcome["status"] | null = null;
        let turnStopMessage = "";
        let turnSaidText = "";
        let turnAcceptedPlan = false;
        let discardedAfterMutation = 0;
        let invalidLineCount = 0;
        const executedLines: string[] = [];
        const stepNotes: string[] = [];

        const enqueueParsed = (items: ParsedLiveLine[]) => {
          for (const item of items) {
            dispatchChain = dispatchChain.then(async () => {
              if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) return;
              if (turnStopStatus || turnDoneSummary !== null || turnInfeasibleReason !== null) return;
              if (item.kind === "empty") return;
              if (item.kind === "invalid") {
                invalidLineCount++;
                stepNotes.push(`ignored invalid line (${item.reason})`);
                return;
              }
              const command = item.command;
              const mutating = isDesktopMutatingLiveCommand(command);

              // Single-mutation observation barrier: discard speculative mutations after frame invalidation!
              if (mutating && turnMutated) {
                discardedAfterMutation++;
                return;
              }

              const dispatched = await this.dispatchGovernedCommand({
                command,
                obs,
                generation,
                scopeGen,
                requestSeq: executedLines.length + 1,
                abort,
                turnMutated,
                hasUnresolvedMutation: unresolvedMutation,
                turnRoute,
                blockedVerifyDuplicateKey: activeVerifyFinish?.blockedDuplicateKey ?? null,
              });

              if (dispatched.kind === "stop") {
                turnStopStatus = dispatched.stopStatus ?? "stopped";
                turnStopMessage = dispatched.stopMessage ?? "Stopped.";
                return;
              }

              executedLines.push(describeLiveCommand(command));
              if (dispatched.summary && command.op === "say") turnSaidText = dispatched.summary;
              if (dispatched.note) stepNotes.push(dispatched.note);
              if (dispatched.execMs !== undefined) turnExecMs = dispatched.execMs;

              if (dispatched.planText && !turnAcceptedPlan) {
                const accepted = acceptSlowShortPlan(
                  dispatched.planText,
                  turn,
                  obs.windowTitle,
                  obs.windowIdentity,
                  this.activePlan,
                );
                if (accepted) {
                  this.activePlan = accepted;
                  turnAcceptedPlan = true;
                  this.options.companion.showStep(`plan: ${accepted.text}`, "preview");
                }
              }

              if (dispatched.kind === "done") {
                turnDoneSummary = dispatched.summary ?? "Done.";
                return;
              }
              if (dispatched.kind === "infeasible") {
                turnInfeasibleReason = dispatched.summary ?? "Requested action is infeasible on current screen.";
                return;
              }

              if (dispatched.mutated) {
                turnMutated = true;
                mutationAttempts++;
                if (dispatched.execution?.mutated) mutationsExecuted++;
                const ev = createEpisodeEvent({
                  turn,
                  frameId: obs.frameId,
                  route: turnRoute,
                  escalationReason: turnRoute === "slow" ? escalationReason : undefined,
                  windowTitle: obs.windowTitle,
                  windowHwnd: obs.windowIdentity?.hwnd ?? obs.windowHwnd,
                  command,
                  resolvedElement: dispatched.element,
                });
                const eventIndex = episodeEvents.length;
                episodeEvents.push(ev);
                if (ev.canonicalAction) lastMutatingCanonicalKey = ev.canonicalAction;
                if (dispatched.execution) {
                  pendingCheck.current = {
                    command,
                    beforeObs: obs,
                    execution: dispatched.execution,
                    element: dispatched.element,
                    eventIndex,
                  };
                  if (dispatched.execution.outcomeUnknown) {
                    unresolvedMutation = true;
                  }
                }
              }
            });
          }
        };

        const callEffort = turnRoute === "slow" ? slowEffort : fastEffort;
        let streamedAnyContent = false;
        const response = await this.options.provider.complete(
          messages,
          undefined,
          (chunk, kind) => {
            if (kind === "reasoning" || kind === "tool") return;
            if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) return;
            if (firstTokenMs === undefined && chunk.length > 0) {
              firstTokenMs = performance.now() - streamStart;
            }
            streamedAnyContent = true;
            const parsed = parser.push(chunk);
            if (parsed.length) enqueueParsed(parsed);
          },
          abort.signal,
          callEffort !== undefined ? { reasoningEffort: callEffort } : undefined,
        );

        // Support non-streaming providers cleanly: feed final content if no deltas arrived.
        if (!streamedAnyContent && response.content) {
          firstTokenMs = performance.now() - streamStart;
          const parsed = parser.push(response.content);
          if (parsed.length) enqueueParsed(parsed);
        }
        const tail = parser.finish();
        if (tail.emitted.length) enqueueParsed(tail.emitted);
        await dispatchChain;

        lastTiming = {
          observeMs,
          firstTokenMs,
          execMs: turnExecMs,
          route: turnRoute,
          escalationReason: turnRoute === "slow" ? escalationReason : undefined,
          distinctEffortTier,
        };
        this.options.companion.showTiming?.(lastTiming, "planner");

        // Record deduplicated 512px thumbnail ONLY when frame changed, privacy-clean (not takeover), and non-private.
        if (
          includeImage
          && obs.historyThumbnailDataUrl
          && turnStopStatus !== "takeover"
          && (obs.frameChanged || this.recentThumbnails.length === 0)
        ) {
          const prevThumb = this.recentThumbnails[this.recentThumbnails.length - 1];
          if (!prevThumb || prevThumb.dataUrl !== obs.historyThumbnailDataUrl) {
            this.recentThumbnails.push({
              frameId: obs.frameId,
              windowTitle: sanitizeLiveSingleLine(obs.windowTitle || "(unknown)", 120),
              dataUrl: obs.historyThumbnailDataUrl,
            });
            if (this.recentThumbnails.length > MAX_ROLLING_THUMBS) {
              this.recentThumbnails.shift();
            }
          }
        }

        // Update inter-turn dual-route trackers & post-Slow VisualCycleTracker reset (prevents back-to-back Slow burn!).
        lastTurnWasSlow = turnRoute === "slow";
        lastTurnAttemptedMutation = turnMutated;
        lastTurnFastInvalid = turnRoute === "fast" && executedLines.length === 0 && invalidLineCount > 0;
        if (turnRoute === "slow") {
          this.visualCycle.reset();
          if (activeVerifyFinish) lastVerifiedFinishKey = activeVerifyFinish.verifyKey;
        }

        if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          return {
            status: "stopped",
            summary: "Stopped by user.",
            turns: turn,
            mutationsExecuted,
            timing: lastTiming,
            slowEscalations: slowEscalationsUsed,
          };
        }
        if (turnStopStatus) {
          return {
            status: turnStopStatus,
            summary: turnStopMessage,
            turns: turn,
            mutationsExecuted,
            lastReadback,
            timing: lastTiming,
            slowEscalations: slowEscalationsUsed,
          };
        }

        // Explicit `infeasible` refusal: NEVER intercepted by `verify_finish` (SkyCUA refusal-precision asymmetry).
        if (turnInfeasibleReason !== null && !unresolvedMutation && !pendingCheck.current) {
          this.transition("stopped", turnInfeasibleReason);
          return {
            status: "infeasible",
            summary: turnInfeasibleReason,
            turns: turn,
            mutationsExecuted,
            lastReadback,
            timing: lastTiming,
            slowEscalations: slowEscalationsUsed,
          };
        }

        // Fast `done` -> check SkyCUA `verify_finish` gate before finalizing!
        if (turnDoneSummary !== null && !unresolvedMutation && !pendingCheck.current) {
          const verifyDecision = shouldVerifyFastFinish({
            mode: this.mode,
            turnRoute,
            turn,
            maxTurns,
            turnMutated,
            hasPendingCheck: false,
            mutationAttempts,
            slowEscalationsUsed,
            lastReadbackVerdict: lastReadback?.verdict,
            unrecoveredStall,
            frameId: obs.frameId,
            lastVerifiedFinishKey,
            config: dualCfg,
          });
          if (verifyDecision.shouldEscalate) {
            pendingVerifyFinish = {
              verifyKey: verifyDecision.verifyKey,
              fastClaim: turnDoneSummary,
              blockedDuplicateKey: lastMutatingCanonicalKey,
            };
            this.options.companion.showStep("Verifying completion...", "running");
            lastFeedback = `deferred fast done for slow verification (${verifyDecision.reason})`;
            this.transition("verifying", "Verifying completion with slow route...");
            continue;
          }
          const unverifiedFinish =
            turnRoute === "fast"
            && mutationAttempts > 0
            && (lastReadback?.verdict === "inconclusive" || unrecoveredStall);
          this.options.companion.showSay(turnDoneSummary);
          this.transition("completed", turnDoneSummary);
          return {
            status: "completed",
            summary: turnDoneSummary,
            turns: turn,
            mutationsExecuted,
            lastReadback,
            timing: lastTiming,
            slowEscalations: slowEscalationsUsed,
            unverifiedFinish: unverifiedFinish || undefined,
          };
        }

        // Prose fallback ALSO honors both unresolved-mutation barrier AND `verify_finish` gate!
        if (!executedLines.length && response.content?.trim()) {
          const fallback = sanitizeLiveSingleLine(response.content, 400);
          if (unresolvedMutation || pendingCheck.current) {
            this.options.companion.showSay(fallback);
            stepNotes.push("cannot complete from prose while a prior mutation remains unverified");
          } else {
            const verifyProse = shouldVerifyFastFinish({
              mode: this.mode,
              turnRoute,
              turn,
              maxTurns,
              turnMutated,
              hasPendingCheck: false,
              mutationAttempts,
              slowEscalationsUsed,
              lastReadbackVerdict: lastReadback?.verdict,
              unrecoveredStall,
              frameId: obs.frameId,
              lastVerifiedFinishKey,
              config: dualCfg,
            });
            if (verifyProse.shouldEscalate) {
              pendingVerifyFinish = {
                verifyKey: verifyProse.verifyKey,
                fastClaim: fallback,
                blockedDuplicateKey: lastMutatingCanonicalKey,
              };
              this.options.companion.showStep("Verifying completion...", "running");
              lastFeedback = `deferred fast prose completion for slow verification (${verifyProse.reason})`;
              this.transition("verifying", "Verifying completion with slow route...");
              continue;
            }
            const unverifiedFinish =
              turnRoute === "fast"
              && mutationAttempts > 0
              && (lastReadback?.verdict === "inconclusive" || unrecoveredStall);
            this.options.companion.showSay(fallback);
            this.transition("completed", fallback);
            return {
              status: "completed",
              summary: fallback,
              turns: turn,
              mutationsExecuted,
              lastReadback,
              timing: lastTiming,
              slowEscalations: slowEscalationsUsed,
              unverifiedFinish: unverifiedFinish || undefined,
            };
          }
        }

        // Only update `lastSummary` from non-deferred `say` lines.
        if (turnSaidText) lastSummary = turnSaidText;

        if (discardedAfterMutation > 0) {
          stepNotes.push(`discarded ${discardedAfterMutation} speculative command(s) after single-mutation barrier`);
        }
        lastFeedback = stepNotes.join(" | ") || "step completed";

        // Guide and dry-run normally finish in one turn unless wait was requested.
        if ((this.mode === "guide" || this.mode === "dry-run") && !turnMutated && !unresolvedMutation) {
          const doneMsg = lastSummary || (this.mode === "guide" ? "Guide annotations displayed." : "Dry-run preview complete.");
          this.transition("completed", doneMsg);
          return {
            status: "completed",
            summary: doneMsg,
            turns: turn,
            mutationsExecuted,
            lastReadback,
            timing: lastTiming,
            slowEscalations: slowEscalationsUsed,
          };
        }

        this.transition("verifying", "Verifying post-action desktop state...");
      }

      if (unresolvedMutation || pendingCheck.current) {
        const msg = lastReadback?.feedback || "Stopped at turn limit with an unverified desktop mutation.";
        this.transition("failed", msg);
        return {
          status: "failed",
          summary: msg,
          turns: maxTurns,
          mutationsExecuted,
          lastReadback,
          timing: lastTiming,
          slowEscalations: slowEscalationsUsed,
        };
      }

      const finalMsg = lastSummary || `Reached max live turns (${maxTurns}).`;
      this.transition("failed", finalMsg);
      return {
        status: "max_turns",
        summary: finalMsg,
        turns: maxTurns,
        mutationsExecuted,
        lastReadback,
        timing: lastTiming,
        slowEscalations: slowEscalationsUsed,
      };
    } catch (error) {
      if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
        return { status: "stopped", summary: "Stopped by user.", turns: 0, mutationsExecuted: 0 };
      }
      const message = error instanceof Error ? error.message : String(error);
      this.transition("failed", message);
      return { status: "failed", summary: message, turns: 0, mutationsExecuted: 0 };
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
        this.running = false;
      }
    }
  }

  private transition(next: LiveSessionState, detail?: string): void {
    this.state = next;
    this.options.companion.setState(next, detail);
  }
}
