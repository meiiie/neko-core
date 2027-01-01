/**
 * Neko Live Runtime composition root (`v2.1.0`).
 * Connects Provider + isolated WindowsLiveComputer + WindowsLiveCompanion (or terminal fallback)
 * + LiveSessionEngine + optional zero-install BrowserVoiceSession (Vietnamese/English streaming ASR).
 */
import { join } from "node:path";

import type { LiveMode } from "../core/live-dsl.ts";
import { resolveLiveEffortPair } from "../core/live-dual-route.ts";
import { LiveSessionEngine, type LiveModeChangeResult, type LiveTurnOutcome } from "../core/live-session.ts";
import type { Provider } from "../core/ports.ts";
import { BrowserVoiceSession } from "./browser-voice.ts";
import type { NekoConfig } from "./config.ts";
import { UnsupportedPlatformLiveComputer, WindowsLiveComputer } from "./live-computer.ts";
import { getProvider } from "./providers.ts";
import { loadSkill } from "./skills.ts";
import {
  TerminalLiveCompanion,
  WindowsLiveCompanion,
  type LiveCompanionHost,
} from "./windows-companion.ts";

export interface LiveRuntimeOptions {
  readonly mode?: LiveMode;
  readonly voice?: boolean;
  readonly voiceLang?: "vi-VN" | "en-US";
  readonly preConsented?: boolean;
  readonly headless?: boolean;
  /** Optional literal window title selector to bind Private App UIA-only isolation at launch. */
  readonly privateWindow?: string;
  readonly provider?: Provider;
  readonly onLog?: (line: string) => void;
  readonly onClosed?: () => void;
}

export class NekoLiveRuntime {
  private readonly provider: Provider;
  private readonly ownsProvider: boolean;
  private readonly computer: WindowsLiveComputer | UnsupportedPlatformLiveComputer;
  private readonly companion: LiveCompanionHost;
  private readonly engine: LiveSessionEngine;
  private voiceSession: BrowserVoiceSession | null = null;
  private activeRunId = 0;
  private closed = false;
  private closeResolve: (() => void) | null = null;
  private readonly closePromise: Promise<void>;
  private readonly log: (line: string) => void;
  private readonly voiceLang: "vi-VN" | "en-US";

  constructor(private readonly cfg: NekoConfig, private readonly options: LiveRuntimeOptions = {}) {
    this.log = options.onLog ?? (() => {});
    this.voiceLang = options.voiceLang ?? "vi-VN";
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
    });

    this.ownsProvider = !options.provider;
    this.provider = options.provider ?? getProvider(cfg);

    const requestedMode = options.mode ?? "guide";
    const initialMode: LiveMode = requestedMode === "drive" && cfg.computerUseInputPolicy !== "foreground"
      ? "background"
      : requestedMode;

    const skill = process.platform === "win32" && !options.headless ? loadSkill("computer-use", process.cwd(), cfg.resolvedHome) : null;
    const scriptsDir = skill ? join(skill.dir, "scripts") : "";

    if (process.platform === "win32" && !options.headless && scriptsDir) {
      this.computer = new WindowsLiveComputer(join(scriptsDir, "resident-uia.ps1"));
      this.companion = new WindowsLiveCompanion(scriptsDir, initialMode, {
        onSubmit: (text) => { void this.submit(text); },
        onModeChange: (nextMode) => { this.setMode(nextMode); },
        onInterrupt: (reason) => {
          this.companion.setDriveActive(false);
          this.engine.interrupt(reason);
        },
        onClearGuide: () => { this.companion.clearGuide(); },
        onPinToggle: () => { void this.togglePinWindow(); },
        onVoiceToggle: () => { void this.toggleVoice(); },
        onClosed: () => { void this.stop(); },
      });
    } else {
      this.computer = process.platform === "win32" && scriptsDir
        ? new WindowsLiveComputer(join(scriptsDir, "resident-uia.ps1"))
        : new UnsupportedPlatformLiveComputer();
      this.companion = new TerminalLiveCompanion(this.log);
    }

    const effortPair = resolveLiveEffortPair(cfg.effort);
    this.engine = new LiveSessionEngine({
      provider: this.provider,
      capture: this.computer,
      executor: this.computer,
      companion: this.companion,
      mode: initialMode,
      inputPolicy: cfg.computerUseInputPolicy,
      osName: process.platform === "win32" ? "Windows 11" : process.platform,
      providerLabel: `${cfg.provider}/${cfg.model || "default"}`,
      hasVision: cfg.vision,
      language: this.voiceLang === "en-US" ? "en" : "vi",
      fastReasoningEffort: effortPair.fastEffort,
      slowReasoningEffort: effortPair.slowEffort,
      preConsented: options.preConsented,
    });
  }

  currentMode(): LiveMode {
    return this.engine.currentMode();
  }

  isVoiceActive(): boolean {
    return this.voiceSession !== null;
  }

  pinnedWindowTitle(): string | null {
    return this.engine.currentPrivateWindow()?.title ?? null;
  }

  async pinWindowBySelector(selector: string): Promise<string> {
    if (!(this.computer instanceof WindowsLiveComputer)) {
      throw new Error("Private window pinning requires Windows 11");
    }
    const bound = await this.computer.resolvePrivateWindow(selector);
    if (bound.title.trim().toLowerCase() === "neko live") {
      throw new Error("Cannot pin the Neko Live HUD itself");
    }
    this.engine.setPrivateWindow(bound);
    const msg = `Pinned private window: ${bound.title} (UIA-only, no desktop screenshots).`;
    this.companion.showStep(msg, "done");
    return msg;
  }

  unpinWindow(): string {
    this.engine.setPrivateWindow(null);
    const msg = "Unpinned private window (returned to normal desktop observation).";
    this.companion.showStep(msg, "done");
    return msg;
  }

  async togglePinWindow(): Promise<void> {
    if (this.engine.currentPrivateWindow()) {
      this.unpinWindow();
      return;
    }
    const candidate = this.engine.lastObservedExternalWindow();
    if (candidate && candidate.hwnd && candidate.title.trim().toLowerCase() !== "neko live") {
      this.engine.setPrivateWindow(candidate);
      this.companion.showStep(`Pinned: ${candidate.title} (UIA-only).`, "done");
      return;
    }
    if (this.computer instanceof WindowsLiveComputer) {
      try {
        const obs = await this.computer.observe({ includeImage: false });
        if (obs.windowIdentity?.hwnd && obs.windowIdentity.title.trim().toLowerCase() !== "neko live") {
          this.engine.setPrivateWindow(obs.windowIdentity);
          this.companion.showStep(`Pinned: ${obs.windowIdentity.title} (UIA-only).`, "done");
          return;
        }
      } catch { /* fall through to friendly hint */ }
    }
    this.companion.showStep("Focus the external window you want to pin, then click Pin (or launch with --private <app>).", "blocked");
  }

  async start(): Promise<void> {
    await this.companion.start();
    this.companion.setMode(this.engine.currentMode(), this.cfg.computerUseInputPolicy);
    this.companion.setState("idle", "Ready");
    if (this.options.privateWindow) {
      await this.pinWindowBySelector(this.options.privateWindow);
    }
    if (this.options.mode === "drive" && this.cfg.computerUseInputPolicy !== "foreground") {
      this.companion.showSay(
        "Drive mode needs computer_use_input_policy=foreground (set in global config or NEKO_COMPUTER_USE_INPUT_POLICY before launch). Started in Background mode instead.",
      );
    }
    if (this.options.voice) {
      await this.startVoice();
    }
  }

  setMode(mode: LiveMode): LiveModeChangeResult {
    const res = this.engine.setMode(mode);
    if (!res.ok) this.companion.showSay(res.message);
    return res;
  }

  async submit(text: string): Promise<LiveTurnOutcome> {
    const runId = ++this.activeRunId;
    const activeDrive = this.engine.currentMode() === "drive" && this.cfg.computerUseInputPolicy === "foreground";
    this.companion.setDriveActive(activeDrive);
    try {
      return await this.engine.runIntent(text);
    } finally {
      // Only the latest active submission may clear Drive monitoring (prevents older interrupted runs from disarming a newer run!).
      if (this.activeRunId === runId) {
        this.companion.setDriveActive(false);
      }
    }
  }

  async toggleVoice(): Promise<void> {
    if (this.voiceSession) {
      await this.stopVoice();
    } else {
      await this.startVoice();
    }
  }

  async startVoice(): Promise<string> {
    if (this.voiceSession) return "Voice bridge is already active.";
    const session = new BrowserVoiceSession({
      lang: this.voiceLang,
      speakResponses: false,
      onInterrupt: () => {
        // Immediate barge-in: pause desktop actions the moment the user begins speaking!
        this.companion.setDriveActive(false);
        this.engine.interrupt("voice_barge_in");
      },
      onEvent: (event) => {
        if (event.type === "transcript-delta" && event.role === "user") {
          this.companion.setPartialTranscript(event.delta);
        } else if (event.type === "state" && event.snapshot.state === "stopped") {
          if (this.voiceSession === session) {
            this.voiceSession = null;
            this.companion.setVoiceActive(false);
          }
        }
      },
      onUtterance: async (utterance) => {
        this.companion.setPartialTranscript("");
        const outcome = await this.submit(utterance);
        return outcome.summary;
      },
    });
    this.voiceSession = session;
    const { url } = await session.start();
    this.companion.setVoiceActive(true);
    this.companion.showStep("Mic bridge opened in browser (press Start to speak; or use Win+H directly in composer).", "done");
    this.log(`[live] voice bridge ready at ${url}`);
    return url;
  }

  async stopVoice(): Promise<void> {
    const active = this.voiceSession;
    this.voiceSession = null;
    this.companion.setVoiceActive(false);
    if (active) await active.stop("live toggle off");
  }

  waitUntilClosed(): Promise<void> {
    return this.closePromise;
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.engine.interrupt("stop");
    await this.stopVoice();
    await this.companion.dispose();
    await this.computer.dispose();
    if (this.ownsProvider) {
      try { await this.provider.dispose?.(); } catch { /* best-effort */ }
    }
    this.closeResolve?.();
    this.options.onClosed?.();
  }
}
