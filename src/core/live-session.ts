/**
 * Neko Live Session Engine (`v2.2.0`).
 *
 * Orchestrates fast, interruptible perception-action turns with:
 * - Explicit consent gate before first screen observation or `drive` mode.
 * - Zero-LLM bilingual instant command grammar (`resolveInstant`) routed through the exact
 *   same governed `LiveSafetyGate` and mode rules as streamed planner commands.
 * - Single-mutation observation barrier: non-mutating `say` / `highlight` / `arrow`
 *   commands render immediately as lines stream in via `onDelta`, while the FIRST
 *   desktop-mutating command executes, invalidates the current frame, discards any
 *   speculative subsequent mutations from the same generation, and re-observes.
 * - Post-action read-back verification (`assessReadback`) across stable UIA identities,
 *   blocking premature completion on ALL completion paths (explicit `done`, prose fallback,
 *   and instant execution) when a mutation outcome is unresolved.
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
  readonly reasoningEffort?: string;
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
  readonly status: "completed" | "stopped" | "paused" | "takeover" | "denied" | "failed" | "max_turns";
  readonly summary: string;
  readonly turns: number;
  readonly mutationsExecuted: number;
  readonly instant?: boolean;
  readonly lastReadback?: LiveReadback;
  readonly timing?: LiveStepTiming;
}

interface PendingMutationCheck {
  readonly command: LiveCommand;
  readonly beforeObs: LiveObservation;
  readonly execution: LiveExecutionResult;
  readonly element?: LiveElementRef;
}

interface PendingCheckBox {
  current: PendingMutationCheck | null;
}

interface CommandDispatchOutcome {
  readonly kind: "continue" | "done" | "stop";
  readonly summary?: string;
  readonly stopStatus?: LiveTurnOutcome["status"];
  readonly stopMessage?: string;
  readonly mutated?: boolean;
  readonly execution?: LiveExecutionResult;
  readonly execMs?: number;
  readonly element?: LiveElementRef;
  readonly note?: string;
}

const DEFAULT_MAX_TURNS = 8;
const MAX_ELEMENTS_IN_PROMPT = 60;

/** Format a compact, injection-delimited desktop observation for the model prompt. */
export function formatLiveObservationPrompt(obs: LiveObservation, extraNote?: string): string {
  const lines: string[] = [
    `FRAME ${obs.frameId}`,
    `WINDOW ${JSON.stringify(obs.windowTitle || "(unknown)")}`,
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
  if (source === "instant") parts.push("instant");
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
   * Increments `scopeGeneration` and revokes active work/approvals immediately so
   * no pending approval or speculative action can execute across a scope change.
   */
  setPrivateWindow(window: LiveWindowIdentity | null): void {
    this.scopeGeneration++;
    this.privateWindow = window;
    this.lastRepeatableNav = undefined;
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

  /** Switch Live mode cleanly; revokes pending approvals and explains foreground policy if needed. */
  setMode(nextMode: LiveMode): LiveModeChangeResult {
    if (nextMode === "drive" && this.options.inputPolicy !== "foreground") {
      const msg =
        "Drive mode requires trusted computer_use_input_policy=foreground " +
        "(set in ~/.neko-core/config.json or NEKO_COMPUTER_USE_INPUT_POLICY=foreground before launch).";
      this.options.companion.showStep(msg, "blocked");
      return { ok: false, message: msg };
    }
    this.scopeGeneration++;
    if (this.running) this.interrupt("stop");
    else this.actionGeneration++;
    this.mode = nextMode;
    this.options.companion.setMode(nextMode, this.options.inputPolicy);
    return { ok: true, message: `Live mode -> ${nextMode}` };
  }

  /**
   * Architectural Stop / Interrupt / Physical Takeover.
   * Synchronously increments `actionGeneration` and aborts any in-flight provider or executor call
   * so ZERO subsequent commands from the cancelled generation can execute.
   */
  interrupt(reason: "stop" | "double_esc" | "takeover" | "voice_barge_in" | "pause"): void {
    this.actionGeneration++;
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
  }): Promise<CommandDispatchOutcome> {
    const { command, obs, generation, scopeGen, requestSeq, abort, turnMutated, hasUnresolvedMutation } = params;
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

    if (this.mode === "dry-run" && command.op !== "say" && command.op !== "done" && command.op !== "wait") {
      const desc = describeLiveCommand(command);
      this.options.companion.showStep(`[preview] ${desc}`, "preview");
      return { kind: "continue", note: `previewed: ${desc}` };
    }

    if (decision.kind === "takeover") {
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
    if (command.op === "done") {
      if (turnMutated || hasUnresolvedMutation) {
        return {
          kind: "continue",
          note: "deferred done until post-mutation read-back verifies the outcome",
        };
      }
      this.options.companion.showSay(command.summary);
      return { kind: "done", summary: command.summary };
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

    // Desktop execution (wait or single mutating command). Measure execMs excluding approval wait!
    const desc = describeLiveCommand(command);
    const mutating = isDesktopMutatingLiveCommand(command);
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

  /** Execute one user intent across instant grammar or bounded observe -> stream -> single-mutation -> read-back turns. */
  async runIntent(userIntent: string): Promise<LiveTurnOutcome> {
    const cleanIntent = userIntent.trim();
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

    if (this.mode === "drive" && this.options.inputPolicy !== "foreground") {
      this.running = false;
      this.activeAbort = null;
      const msg =
        "Drive mode requires trusted computer_use_input_policy=foreground " +
        "(set in global config or NEKO_COMPUTER_USE_INPUT_POLICY=foreground before starting Neko).";
      this.transition("failed", msg);
      return { status: "denied", summary: msg, turns: 0, mutationsExecuted: 0 };
    }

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
      let lastFeedback = "";
      let lastSummary = "";
      let lastReadback: LiveReadback | undefined;
      let lastTiming: LiveStepTiming | undefined;
      const pendingCheck: PendingCheckBox = { current: null };
      let unresolvedMutation = false;
      let previousFrameDigest: string | null = null;
      const history: Array<{ role: "user" | "assistant"; content: string }> = [];

      for (let turn = 1; turn <= maxTurns; turn++) {
        if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          return { status: "stopped", summary: "Stopped by user.", turns: turn - 1, mutationsExecuted };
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
          return { status: "stopped", summary: "Stopped by user.", turns: turn - 1, mutationsExecuted };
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
          if (lastTiming) {
            lastTiming = { ...lastTiming, readbackMs };
            this.options.companion.showTiming?.(lastTiming, "planner");
          }
          if (rb.verdict === "verified") {
            unresolvedMutation = false;
            readbackNote = `READBACK_VERIFIED (${rb.reasonCode}): ${rb.feedback}`;
          } else if (rb.verdict === "takeover") {
            unresolvedMutation = true;
            this.transition("paused", rb.feedback);
            this.options.companion.showStep(rb.feedback, "blocked");
            return {
              status: "takeover",
              summary: rb.feedback,
              turns: turn,
              mutationsExecuted,
              lastReadback: rb,
              timing: lastTiming,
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
              timing: { observeMs },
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
            });
            if (dispatched.kind === "stop") {
              const status = dispatched.stopStatus ?? "stopped";
              return {
                status,
                summary: dispatched.stopMessage ?? "Stopped.",
                turns: 1,
                mutationsExecuted,
                instant: true,
                timing: { observeMs, execMs: dispatched.execMs },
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
            };
          }
        }

        // Track visual stall/oscillation via shared VisualCycleTracker when screenshots are present.
        let loopAdvisory = "";
        if (obs.imageDataUrl) {
          const cycle = this.visualCycle.observe([{ type: "image_url", image_url: { url: obs.imageDataUrl } }]);
          if (cycle) loopAdvisory = cycle.advisory;
          previousFrameDigest = obs.imageDataUrl.slice(0, 64);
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
        });

        const turnNoteParts = [
          `USER_INTENT: ${cleanIntent}`,
          lastFeedback ? `PREVIOUS_STEP_RESULT: ${lastFeedback}` : "",
          readbackNote,
          loopAdvisory,
        ].filter(Boolean);
        const obsPrompt = formatLiveObservationPrompt(obs, turnNoteParts.join("\n"));

        const userContent = obs.imageDataUrl && (obs.frameChanged || turn === 1 || !previousFrameDigest)
          ? [
              { type: "text", text: obsPrompt },
              { type: "image_url", image_url: { url: obs.imageDataUrl } },
            ]
          : obsPrompt;

        const messages = [
          { role: "system", content: systemPrompt },
          ...history.slice(-6),
          { role: "user", content: userContent },
        ];

        // 2. Stream lines and dispatch non-mutating + at most ONE mutating command per frame.
        this.transition("streaming", "Thinking...");
        const streamStart = performance.now();
        let firstTokenMs: number | undefined;
        let turnExecMs: number | undefined;
        const parser = new LiveLineParser();
        let dispatchChain: Promise<void> = Promise.resolve();
        let turnMutated = false;
        let turnDoneSummary: string | null = null;
        let turnStopStatus: LiveTurnOutcome["status"] | null = null;
        let turnStopMessage = "";
        let discardedAfterMutation = 0;
        const executedLines: string[] = [];
        const stepNotes: string[] = [];

        const enqueueParsed = (items: ParsedLiveLine[]) => {
          for (const item of items) {
            dispatchChain = dispatchChain.then(async () => {
              if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) return;
              if (turnStopStatus || turnDoneSummary !== null) return;
              if (item.kind === "empty") return;
              if (item.kind === "invalid") {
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
              });

              if (dispatched.kind === "stop") {
                turnStopStatus = dispatched.stopStatus ?? "stopped";
                turnStopMessage = dispatched.stopMessage ?? "Stopped.";
                return;
              }

              executedLines.push(item.raw);
              if (dispatched.summary) lastSummary = dispatched.summary;
              if (dispatched.note) stepNotes.push(dispatched.note);
              if (dispatched.execMs !== undefined) turnExecMs = dispatched.execMs;

              if (dispatched.kind === "done") {
                turnDoneSummary = dispatched.summary ?? "Done.";
                return;
              }

              if (dispatched.mutated) {
                turnMutated = true;
                if (dispatched.execution?.mutated) mutationsExecuted++;
                if (dispatched.execution) {
                  pendingCheck.current = {
                    command,
                    beforeObs: obs,
                    execution: dispatched.execution,
                    element: dispatched.element,
                  };
                  if (dispatched.execution.outcomeUnknown) {
                    unresolvedMutation = true;
                  }
                }
              }
            });
          }
        };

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
          { reasoningEffort: this.options.reasoningEffort ?? "low" },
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

        lastTiming = { observeMs, firstTokenMs, execMs: turnExecMs };
        this.options.companion.showTiming?.(lastTiming, "planner");

        if (generation !== this.actionGeneration || scopeGen !== this.scopeGeneration || abort.signal.aborted) {
          return { status: "stopped", summary: "Stopped by user.", turns: turn, mutationsExecuted, timing: lastTiming };
        }
        if (turnStopStatus) {
          return { status: turnStopStatus, summary: turnStopMessage, turns: turn, mutationsExecuted, lastReadback, timing: lastTiming };
        }
        if (turnDoneSummary !== null && !unresolvedMutation && !pendingCheck.current) {
          this.transition("completed", turnDoneSummary);
          return { status: "completed", summary: turnDoneSummary, turns: turn, mutationsExecuted, lastReadback, timing: lastTiming };
        }

        // Prose fallback ALSO honors the pending-verification / unresolved-mutation barrier!
        if (!executedLines.length && response.content?.trim()) {
          const fallback = response.content.trim().slice(0, 400);
          if (unresolvedMutation || pendingCheck.current) {
            this.options.companion.showSay(fallback);
            stepNotes.push("cannot complete from prose while a prior mutation remains unverified");
          } else {
            this.options.companion.showSay(fallback);
            this.transition("completed", fallback);
            return { status: "completed", summary: fallback, turns: turn, mutationsExecuted, lastReadback, timing: lastTiming };
          }
        }

        if (discardedAfterMutation > 0) {
          stepNotes.push(`discarded ${discardedAfterMutation} speculative command(s) after single-mutation barrier`);
        }
        lastFeedback = stepNotes.join(" | ") || "step completed";
        history.push({ role: "user", content: `FRAME ${obs.frameId} WINDOW ${obs.windowTitle}` });
        history.push({ role: "assistant", content: executedLines.join("\n") || "(no commands)" });

        // Guide and dry-run normally finish in one turn unless wait was requested.
        if ((this.mode === "guide" || this.mode === "dry-run") && !turnMutated && !unresolvedMutation) {
          const doneMsg = lastSummary || (this.mode === "guide" ? "Guide annotations displayed." : "Dry-run preview complete.");
          this.transition("completed", doneMsg);
          return { status: "completed", summary: doneMsg, turns: turn, mutationsExecuted, lastReadback, timing: lastTiming };
        }

        this.transition("verifying", "Verifying post-action desktop state...");
      }

      if (unresolvedMutation || pendingCheck.current) {
        const msg = lastReadback?.feedback || "Stopped at turn limit with an unverified desktop mutation.";
        this.transition("failed", msg);
        return { status: "failed", summary: msg, turns: maxTurns, mutationsExecuted, lastReadback, timing: lastTiming };
      }

      const finalMsg = lastSummary || `Reached max live turns (${maxTurns}).`;
      this.transition("completed", finalMsg);
      return { status: "max_turns", summary: finalMsg, turns: maxTurns, mutationsExecuted, lastReadback, timing: lastTiming };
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
