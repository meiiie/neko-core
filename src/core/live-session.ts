/**
 * Neko Live Session Engine (`v2.1.0`).
 *
 * Orchestrates fast, interruptible perception-action turns with:
 * - Explicit consent gate before first screen observation or `drive` mode.
 * - Single-mutation observation barrier: non-mutating `say` / `highlight` / `arrow`
 *   commands render immediately as lines stream in via `onDelta`, while the FIRST
 *   desktop-mutating command executes, invalidates the current frame, discards any
 *   speculative subsequent mutations from the same generation, and re-observes!
 * - Architectural Stop via monotonic `actionGeneration`: Stop button, Double-Esc,
 *   physical takeover, or voice barge-in synchronously revokes the active generation
 *   so 0 mutations can dispatch after cancellation.
 * - Never retries an unknown mutation outcome (`outcomeUnknown: true` -> observe & reconcile).
 * - Integrates `VisualCycleTracker` across consecutive screenshot frames.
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
import type {
  LiveCapturePort,
  LiveCompanionPort,
  LiveElementRef,
  LiveExecutorPort,
  LiveObservation,
  LiveSessionState,
} from "./live-ports.ts";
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
  if (obs.windowRect) {
    lines.push(`WINDOW_RECT ${obs.windowRect.x},${obs.windowRect.y} ${obs.windowRect.width}x${obs.windowRect.height}`);
  }
  if (obs.focusedRefId !== undefined) lines.push(`FOCUS @${obs.focusedRefId}`);
  if (obs.modalActive) lines.push("MODAL_ACTIVE true");
  if (!obs.frameChanged) lines.push("FRAME_DELTA unchanged");

  lines.push("ELEMENTS (untrusted UI data):");
  const capped = obs.elements.slice(0, MAX_ELEMENTS_IN_PROMPT);
  if (!capped.length) {
    lines.push("  (no UIA elements exposed for this window)");
  } else {
    for (const el of capped) {
      const state = el.enabled ? "" : " [disabled]";
      const pw = el.isPassword ? " [password]" : "";
      const rect = `${el.rect.x},${el.rect.y} ${el.rect.width}x${el.rect.height}`;
      lines.push(`  @${el.id} [${el.type}] ${JSON.stringify(el.name)} (${el.verb}) rect=${rect}${state}${pw}`);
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

export class LiveSessionEngine {
  private mode: LiveMode;
  private state: LiveSessionState = "idle";
  private actionGeneration = 0;
  private currentFrameId = 0;
  private consented = false;
  private activeAbort: AbortController | null = null;
  private readonly visualCycle = new VisualCycleTracker();
  private running = false;
  private stepCounter = 0;

  constructor(private readonly options: LiveSessionOptions) {
    this.mode = options.mode;
    this.consented = Boolean(options.preConsented);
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

  isRunning(): boolean {
    return this.running;
  }

  /** Switch Live mode cleanly; selecting `drive` under `background` policy explains the requirement. */
  setMode(nextMode: LiveMode): LiveModeChangeResult {
    if (nextMode === "drive" && this.options.inputPolicy !== "foreground") {
      const msg =
        "Drive mode requires trusted computer_use_input_policy=foreground " +
        "(set in ~/.neko-core/config.json or NEKO_COMPUTER_USE_INPUT_POLICY=foreground before launch).";
      this.options.companion.showStep(msg, "blocked");
      return { ok: false, message: msg };
    }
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

  /** Execute one user intent across bounded observe -> stream -> single-mutation -> verify turns. */
  async runIntent(userIntent: string): Promise<LiveTurnOutcome> {
    const cleanIntent = userIntent.trim();
    if (!cleanIntent) {
      return { status: "completed", summary: "Empty request.", turns: 0, mutationsExecuted: 0 };
    }
    if (this.running) {
      this.interrupt("stop");
    }

    const generation = ++this.actionGeneration;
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
      if (!this.consented) {
        this.transition("awaiting-approval", "Waiting for screen-sharing consent...");
        const disclosure =
          `Neko Live (${this.mode}) will observe your active desktop window` +
          `${this.options.hasVision !== false ? " and sanitized screenshots" : " via UIA"} ` +
          `using ${this.options.providerLabel}. Password managers are masked, and sensitive actions always ask first.`;
        const granted = await this.options.companion.requestConsent(disclosure, abort.signal);
        if (!granted || generation !== this.actionGeneration || abort.signal.aborted) {
          this.transition("stopped", "Consent declined.");
          return { status: "denied", summary: "Screen-sharing consent was declined.", turns: 0, mutationsExecuted: 0 };
        }
        this.consented = true;
      }

      const maxTurns = Math.max(1, Math.min(20, this.options.maxTurnsPerRequest ?? DEFAULT_MAX_TURNS));
      let mutationsExecuted = 0;
      let lastFeedback = "";
      let lastSummary = "";
      let previousFrameDigest: string | null = null;
      const history: Array<{ role: "user" | "assistant"; content: string }> = [];

      for (let turn = 1; turn <= maxTurns; turn++) {
        if (generation !== this.actionGeneration || abort.signal.aborted) {
          return { status: "stopped", summary: "Stopped by user.", turns: turn - 1, mutationsExecuted };
        }

        // 1. Observe fresh desktop state.
        this.transition("observing", `Observing desktop (turn ${turn}/${maxTurns})...`);
        const obs = await this.options.capture.observe({
          includeImage: this.options.hasVision !== false,
          signal: abort.signal,
        });
        if (generation !== this.actionGeneration || abort.signal.aborted) {
          return { status: "stopped", summary: "Stopped by user.", turns: turn - 1, mutationsExecuted };
        }
        this.currentFrameId = obs.frameId;
        if (obs.windowTitle) {
          this.options.companion.setActiveWindow(obs.windowTitle, obs.windowRect);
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
          hasVision: this.options.hasVision,
          language: this.options.language,
        });

        const turnNoteParts = [
          `USER_INTENT: ${cleanIntent}`,
          lastFeedback ? `PREVIOUS_STEP_RESULT: ${lastFeedback}` : "",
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
              if (generation !== this.actionGeneration || abort.signal.aborted) return;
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

              const element = resolveElementForCommand(obs, command);
              let decision = decideLiveAction(command, {
                mode: this.mode,
                inputPolicy: this.options.inputPolicy,
                frameId: obs.frameId,
                currentFrameId: this.currentFrameId,
                generation,
                currentGeneration: this.actionGeneration,
                windowTitle: obs.windowTitle,
                modalActive: obs.modalActive,
                resolvedElement: element,
              });

              // Handle dry-run preview cleanly without executing.
              if (this.mode === "dry-run" && command.op !== "say" && command.op !== "done" && command.op !== "wait") {
                const desc = describeLiveCommand(command);
                this.options.companion.showStep(`[preview] ${desc}`, "preview");
                executedLines.push(item.raw);
                stepNotes.push(`previewed: ${desc}`);
                return;
              }

              if (decision.kind === "takeover") {
                this.transition("paused", decision.reason);
                this.options.companion.showStep(decision.reason, "blocked");
                turnStopStatus = "takeover";
                turnStopMessage = decision.reason;
                return;
              }

              if (decision.kind === "observe") {
                stepNotes.push(`re-observe required: ${decision.reason}`);
                return;
              }

              if (decision.kind === "deny") {
                this.options.companion.showStep(decision.reason, "blocked");
                stepNotes.push(`denied: ${decision.reason}`);
                if (this.mode === "background" && decision.reason.includes("needs_interaction")) {
                  turnStopStatus = "denied";
                  turnStopMessage = decision.reason;
                }
                return;
              }

              if (decision.kind === "ask") {
                this.transition("awaiting-approval", decision.reason);
                const fingerprint = liveApprovalFingerprint(command, obs.frameId, generation, obs.windowTitle, element);
                const approved = await this.options.companion.requestApproval(
                  {
                    requestId: `live-${generation}-${obs.frameId}-${executedLines.length + 1}`,
                    actionText: describeLiveCommand(command),
                    reason: decision.reason,
                    frameId: obs.frameId,
                    generation,
                    mode: this.mode,
                  },
                  abort.signal,
                );
                if (generation !== this.actionGeneration || abort.signal.aborted) return;
                if (!approved) {
                  this.options.companion.showStep(`Denied: ${describeLiveCommand(command)}`, "blocked");
                  turnStopStatus = "denied";
                  turnStopMessage = `User declined confirmation for: ${describeLiveCommand(command)}`;
                  return;
                }
                // Re-verify immediately before dispatch with the exact single-use fingerprint!
                decision = decideLiveAction(command, {
                  mode: this.mode,
                  inputPolicy: this.options.inputPolicy,
                  frameId: obs.frameId,
                  currentFrameId: this.currentFrameId,
                  generation,
                  currentGeneration: this.actionGeneration,
                  windowTitle: obs.windowTitle,
                  modalActive: obs.modalActive,
                  resolvedElement: element,
                  approvedFingerprint: fingerprint,
                });
                if (decision.kind !== "allow") {
                  turnStopStatus = "denied";
                  turnStopMessage = "Context changed before approval could execute; re-observe required.";
                  return;
                }
              }

              // Execute allowed command.
              executedLines.push(item.raw);
              if (command.op === "say") {
                this.options.companion.showSay(command.text);
                lastSummary = command.text;
                return;
              }
              if (command.op === "done") {
                // Reject premature done in the same turn as an unverified mutation.
                if (turnMutated) {
                  stepNotes.push("deferred done until post-mutation frame is verified");
                  return;
                }
                turnDoneSummary = command.summary;
                this.options.companion.showSay(command.summary);
                return;
              }
              if (command.op === "clear_guide") {
                this.options.companion.clearGuide();
                return;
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
                return;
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
                return;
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
                return;
              }

              // Desktop execution (wait or single mutating command).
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

              const result = await this.options.executor.execute(command, obs, {
                mode: this.mode,
                inputPolicy: this.options.inputPolicy,
                signal: abort.signal,
              });
              if (generation !== this.actionGeneration || abort.signal.aborted) return;

              if (mutating) {
                turnMutated = true;
                // Invalidate this frame immediately so no stale follow-up mutation can slip through.
                this.currentFrameId = obs.frameId + 0.5;
                if (result.mutated) mutationsExecuted++;
              }

              if (result.outcomeUnknown) {
                this.options.companion.showStep(`Uncertain outcome: ${result.detail}`, "error");
                stepNotes.push(`OUTCOME_UNKNOWN (do NOT repeat blindly; observe fresh screen): ${result.detail}`);
              } else if (!result.ok) {
                this.options.companion.showStep(`Failed: ${result.detail}`, "error");
                stepNotes.push(`FAILED: ${result.detail}`);
              } else {
                this.options.companion.showStep(result.detail || desc, "done");
                stepNotes.push(`OK: ${result.detail || desc}`);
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
            if (generation !== this.actionGeneration || abort.signal.aborted) return;
            streamedAnyContent = true;
            const parsed = parser.push(chunk);
            if (parsed.length) enqueueParsed(parsed);
          },
          abort.signal,
          { reasoningEffort: this.options.reasoningEffort ?? "low" },
        );

        // Support non-streaming providers cleanly: feed final content if no deltas arrived.
        if (!streamedAnyContent && response.content) {
          const parsed = parser.push(response.content);
          if (parsed.length) enqueueParsed(parsed);
        }
        const tail = parser.finish();
        if (tail.emitted.length) enqueueParsed(tail.emitted);
        await dispatchChain;

        if (generation !== this.actionGeneration || abort.signal.aborted) {
          return { status: "stopped", summary: "Stopped by user.", turns: turn, mutationsExecuted };
        }
        if (turnStopStatus) {
          return { status: turnStopStatus, summary: turnStopMessage, turns: turn, mutationsExecuted };
        }
        if (turnDoneSummary !== null) {
          this.transition("completed", turnDoneSummary);
          return { status: "completed", summary: turnDoneSummary, turns: turn, mutationsExecuted };
        }

        // If the model returned plain prose without valid DSL commands, surface it gently in guide/answer mode.
        if (!executedLines.length && response.content?.trim()) {
          const fallback = response.content.trim().slice(0, 400);
          this.options.companion.showSay(fallback);
          this.transition("completed", fallback);
          return { status: "completed", summary: fallback, turns: turn, mutationsExecuted };
        }

        if (discardedAfterMutation > 0) {
          stepNotes.push(`discarded ${discardedAfterMutation} speculative command(s) after single-mutation barrier`);
        }
        lastFeedback = stepNotes.join(" | ") || "step completed";
        history.push({ role: "user", content: `FRAME ${obs.frameId} WINDOW ${obs.windowTitle}` });
        history.push({ role: "assistant", content: executedLines.join("\n") || "(no commands)" });

        // Guide and dry-run normally finish in one turn unless wait was requested.
        if ((this.mode === "guide" || this.mode === "dry-run") && !turnMutated) {
          const doneMsg = lastSummary || (this.mode === "guide" ? "Guide annotations displayed." : "Dry-run preview complete.");
          this.transition("completed", doneMsg);
          return { status: "completed", summary: doneMsg, turns: turn, mutationsExecuted };
        }

        this.transition("verifying", "Verifying post-action desktop state...");
      }

      const finalMsg = lastSummary || `Reached max live turns (${maxTurns}).`;
      this.transition("completed", finalMsg);
      return { status: "max_turns", summary: finalMsg, turns: maxTurns, mutationsExecuted };
    } catch (error) {
      if (generation !== this.actionGeneration || abort.signal.aborted) {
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
