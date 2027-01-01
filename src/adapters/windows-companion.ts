/**
 * Windows native Live Companion adapter (`live-hud.ps1` Win32/WinForms GDI+ HUD + `live-guide.ps1` click-through canvas)
 * plus a cross-OS terminal fallback for macOS/Linux.
 *
 * Security & lifecycle guarantees:
 * - Launches trusted Windows PowerShell strictly from System32 (`resolveWindowsSystemExecutable`)
 *   with `minimalWindowsSystemEnv()` so provider API keys never enter helper environments.
 * - Uses bounded stdin/stdout JSON-lines IPC with sessionId + automatic parent-EOF exit.
 * - Pending consent / confirmation prompts fail closed (`false`) if aborted or if the HUD closes.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createInterface as createAsyncReadline } from "node:readline/promises";

import type { ComputerInputPolicy } from "../core/computer-input-policy.ts";
import type { LiveMode } from "../core/live-dsl.ts";
import type {
  LiveApprovalRequest,
  LiveCompanionPort,
  LiveGuideAnnotation,
  LiveRect,
  LiveSessionState,
  LiveStepTiming,
} from "../core/live-ports.ts";
import { terminalSafeText } from "../shared/terminal-text.ts";
import { minimalWindowsSystemEnv, resolveWindowsSystemExecutable } from "../shared/windows-system.ts";
import { isBool, isJsonObject, isText } from "../shared/wire.ts";

const WINDOWS_POWERSHELL = process.platform === "win32"
  ? resolveWindowsSystemExecutable("WindowsPowerShell\\v1.0\\powershell.exe")
  : null;
const WINDOWS_TASKKILL = process.platform === "win32"
  ? resolveWindowsSystemExecutable("taskkill.exe")
  : null;

export interface CompanionCallbacks {
  onSubmit?: (text: string) => void;
  onModeChange?: (mode: LiveMode) => void;
  onInterrupt?: (reason: "stop" | "double_esc" | "takeover") => void;
  onClearGuide?: () => void;
  onPinToggle?: () => void;
  onVoiceToggle?: () => void;
  onClosed?: () => void;
}

export interface LiveCompanionHost extends LiveCompanionPort {
  start(): Promise<void>;
  setDriveActive(active: boolean): void;
  setVoiceActive(active: boolean): void;
  setPartialTranscript(text: string): void;
  focusComposer(): void;
  dispose(): Promise<void>;
}

type CompanionOutboundMessage =
  | { readonly type: "state"; readonly state: LiveSessionState; readonly detail: string }
  | { readonly type: "mode"; readonly mode: LiveMode; readonly inputPolicy: ComputerInputPolicy }
  | { readonly type: "say"; readonly text: string }
  | { readonly type: "step"; readonly text: string; readonly status: "running" | "done" | "preview" | "blocked" | "error" }
  | { readonly type: "highlight"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly label: string; readonly stepNumber: number }
  | { readonly type: "arrow"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly label: string; readonly stepNumber: number }
  | { readonly type: "clear" }
  | { readonly type: "window"; readonly title: string; readonly rect: LiveRect | null; readonly privateScope?: boolean }
  | { readonly type: "cursor"; readonly x: number; readonly y: number; readonly label: string; readonly pulse: boolean }
  | { readonly type: "drive"; readonly active: boolean }
  | { readonly type: "pin_state"; readonly title: string }
  | { readonly type: "timing"; readonly summary: string }
  | { readonly type: "voice_state"; readonly active: boolean }
  | { readonly type: "partial_transcript"; readonly text: string }
  | { readonly type: "focus_composer" }
  | { readonly type: "confirm_request"; readonly requestId: string; readonly actionText: string; readonly reason: string }
  | { readonly type: "consent_request"; readonly requestId: string; readonly disclosure: string }
  | { readonly type: "exit" };

function isLiveMode(value: string): value is LiveMode {
  return value === "guide" || value === "background" || value === "dry-run" || value === "drive";
}

function killTreeSync(child: ChildProcessWithoutNullStreams | null): void {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (child.pid && process.platform === "win32" && WINDOWS_TASKKILL) {
      spawnSync(WINDOWS_TASKKILL, ["/pid", String(child.pid), "/t", "/f"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 3_000,
      });
    } else {
      child.kill();
    }
  } catch { /* best-effort teardown */ }
}

/** Native Windows 11 Win32/WinForms GDI+ floating HUD + separate click-through Guide/Cursor overlay. */
export class WindowsLiveCompanion implements LiveCompanionHost {
  private readonly sessionId = randomBytes(8).toString("hex");
  private hud: ChildProcessWithoutNullStreams | null = null;
  private guide: ChildProcessWithoutNullStreams | null = null;
  private readonly pendingPrompts = new Map<string, (approved: boolean) => void>();
  private disposed = false;
  private exitHandlerInstalled = false;
  private readonly onProcessExit = () => {
    killTreeSync(this.hud);
    killTreeSync(this.guide);
  };

  constructor(
    private readonly scriptsDir: string,
    private readonly initialMode: LiveMode,
    private readonly callbacks: CompanionCallbacks = {},
  ) {}

  async start(): Promise<void> {
    if (this.disposed) throw new Error("WindowsLiveCompanion was already disposed");
    if (process.platform !== "win32" || !WINDOWS_POWERSHELL) {
      throw new Error("WindowsLiveCompanion requires Windows PowerShell under System32");
    }
    const hudScript = join(this.scriptsDir, "live-hud.ps1");
    const guideScript = join(this.scriptsDir, "live-guide.ps1");
    if (!existsSync(hudScript) || !existsSync(guideScript)) {
      throw new Error("Bundled live companion scripts (live-hud.ps1 / live-guide.ps1) are missing");
    }

    if (!this.exitHandlerInstalled) {
      this.exitHandlerInstalled = true;
      process.once("exit", this.onProcessExit);
    }

    const env = minimalWindowsSystemEnv();
    await Promise.all([
      this.spawnHelper("guide", guideScript, ["-sessionId", this.sessionId], env),
      this.spawnHelper("hud", hudScript, ["-sessionId", this.sessionId, "-initialMode", this.initialMode], env),
    ]);
  }

  private spawnHelper(
    role: "hud" | "guide",
    scriptPath: string,
    extraArgs: string[],
    env: NodeJS.ProcessEnv,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(
        WINDOWS_POWERSHELL!,
        ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...extraArgs],
        {
          cwd: this.scriptsDir,
          env,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      if (role === "hud") this.hud = child;
      else this.guide = child;
      // Guard against async EPIPE if a helper exits right as a command or teardown write fires.
      child.stdin.on("error", () => {});

      let settled = false;
      let stderrTail = "";
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killTreeSync(child);
        const detail = stderrTail.trim();
        reject(new Error(`Neko Live ${role} failed to initialize within 40s${detail ? `: ${detail}` : ""}`));
      }, 40_000);

      child.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
      });

      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        let parsed: ReturnType<typeof JSON.parse>;
        try { parsed = JSON.parse(line); } catch { return; }
        if (!isJsonObject(parsed)) return;
        if (isText(parsed.sessionId) && parsed.sessionId !== this.sessionId) return;
        const event = isText(parsed.event) ? parsed.event : "";
        if (event === "ready" && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
          return;
        }
        this.handleEvent(role, event, parsed);
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      child.once("close", (code) => {
        rl.close();
        if (role === "hud" && this.hud === child) this.hud = null;
        if (role === "guide" && this.guide === child) this.guide = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const detail = stderrTail.trim();
          reject(new Error(`Neko Live ${role} exited prematurely (${code ?? "?"})${detail ? `: ${detail}` : ""}`));
          return;
        }
        if (role === "hud") {
          this.failPendingPrompts();
          if (!this.disposed) this.callbacks.onClosed?.();
        }
        if (role === "guide" && !this.disposed) {
          // Loss of the input monitor revokes Drive safety immediately.
          this.callbacks.onInterrupt?.("stop");
        }
      });
    });
  }

  private handleEvent(role: "hud" | "guide", event: string, data: Record<string, ReturnType<typeof JSON.parse>>): void {
    if (event === "interrupt") {
      const reason = data.reason === "double_esc"
        ? "double_esc"
        : data.reason === "takeover"
          ? "takeover"
          : "stop";
      this.callbacks.onInterrupt?.(reason);
      return;
    }
    if (event === "stop") {
      this.failPendingPrompts();
      this.callbacks.onInterrupt?.("stop");
      return;
    }
    if (role !== "hud") return;
    if (event === "submit" && isText(data.text)) {
      this.callbacks.onSubmit?.(data.text);
    } else if (event === "mode_change" && isText(data.mode) && isLiveMode(data.mode)) {
      this.callbacks.onModeChange?.(data.mode);
    } else if (event === "clear_guide") {
      this.clearGuide();
      this.callbacks.onClearGuide?.();
    } else if (event === "pin_toggle") {
      this.callbacks.onPinToggle?.();
    } else if (event === "voice_toggle") {
      this.callbacks.onVoiceToggle?.();
    } else if ((event === "confirm_reply" || event === "consent_reply") && isText(data.requestId) && isBool(data.approved)) {
      const waiter = this.pendingPrompts.get(data.requestId);
      if (waiter) {
        this.pendingPrompts.delete(data.requestId);
        waiter(data.approved);
      }
    } else if (event === "closed") {
      this.failPendingPrompts();
      if (!this.disposed) this.callbacks.onClosed?.();
    }
  }

  private sendTo(target: ChildProcessWithoutNullStreams | null, payload: CompanionOutboundMessage): void {
    if (!target || target.killed || target.exitCode !== null || target.stdin.destroyed) return;
    try {
      target.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
    } catch { /* helper closed */ }
  }

  setState(state: LiveSessionState, detail?: string): void {
    this.sendTo(this.hud, { type: "state", state, detail: detail ?? "" });
  }

  setMode(mode: LiveMode, inputPolicy: ComputerInputPolicy): void {
    this.sendTo(this.hud, { type: "mode", mode, inputPolicy });
  }

  showSay(text: string): void {
    this.sendTo(this.hud, { type: "say", text });
  }

  showStep(text: string, status: "running" | "done" | "preview" | "blocked" | "error"): void {
    const prefix = status === "done" ? "[ok] "
      : status === "preview" ? "[dry-run] "
        : status === "blocked" ? "[guard] "
          : status === "error" ? "[err] "
            : "... ";
    this.sendTo(this.hud, { type: "step", text: `${prefix}${text}`, status });
  }

  showGuide(annotation: LiveGuideAnnotation): void {
    if (annotation.kind === "highlight") {
      this.sendTo(this.guide, {
        type: "highlight",
        x: Math.round(annotation.x),
        y: Math.round(annotation.y),
        width: Math.round(annotation.width ?? 120),
        height: Math.round(annotation.height ?? 36),
        label: annotation.label,
        stepNumber: annotation.stepNumber ?? 0,
      });
    } else {
      this.sendTo(this.guide, {
        type: "arrow",
        x1: Math.round(annotation.x),
        y1: Math.round(annotation.y),
        x2: Math.round(annotation.x2 ?? annotation.x + 80),
        y2: Math.round(annotation.y2 ?? annotation.y),
        label: annotation.label,
        stepNumber: annotation.stepNumber ?? 0,
      });
    }
  }

  clearGuide(): void {
    this.sendTo(this.guide, { type: "clear" });
  }

  setActiveWindow(title: string, rect?: LiveRect, privateScope = false): void {
    this.sendTo(this.guide, { type: "window", title, rect: rect ?? null, privateScope });
  }

  setPinnedWindow(title: string | null): void {
    this.sendTo(this.hud, { type: "pin_state", title: title ?? "" });
  }

  showTiming(timing: LiveStepTiming, source: "instant" | "planner"): void {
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
    this.sendTo(this.hud, { type: "timing", summary: parts.join(" · ") });
  }

  moveAgentCursor(x: number, y: number, label: string, pulse = false): void {
    this.sendTo(this.guide, { type: "cursor", x: Math.round(x), y: Math.round(y), label, pulse });
  }

  setDriveActive(active: boolean): void {
    this.sendTo(this.guide, { type: "drive", active });
  }

  setVoiceActive(active: boolean): void {
    this.sendTo(this.hud, { type: "voice_state", active });
  }

  setPartialTranscript(text: string): void {
    this.sendTo(this.hud, { type: "partial_transcript", text });
  }

  focusComposer(): void {
    this.sendTo(this.hud, { type: "focus_composer" });
  }

  requestApproval(request: LiveApprovalRequest, signal?: AbortSignal): Promise<boolean> {
    if (!this.hud || signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const done = (approved: boolean) => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingPrompts.delete(request.requestId);
        resolve(approved);
      };
      const onAbort = () => done(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pendingPrompts.set(request.requestId, done);
      this.sendTo(this.hud, {
        type: "confirm_request",
        requestId: request.requestId,
        actionText: request.actionText,
        reason: request.reason,
      });
    });
  }

  requestConsent(disclosure: string, signal?: AbortSignal): Promise<boolean> {
    if (!this.hud || signal?.aborted) return Promise.resolve(false);
    const requestId = `consent-${randomBytes(4).toString("hex")}`;
    return new Promise<boolean>((resolve) => {
      const done = (approved: boolean) => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingPrompts.delete(requestId);
        resolve(approved);
      };
      const onAbort = () => done(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pendingPrompts.set(requestId, done);
      this.sendTo(this.hud, { type: "consent_request", requestId, disclosure });
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.failPendingPrompts();
    if (this.exitHandlerInstalled) {
      process.off("exit", this.onProcessExit);
      this.exitHandlerInstalled = false;
    }
    const hud = this.hud;
    const guide = this.guide;
    this.hud = null;
    this.guide = null;
    this.sendTo(hud, { type: "exit" });
    this.sendTo(guide, { type: "exit" });
    try { hud?.stdin.end(); } catch {}
    try { guide?.stdin.end(); } catch {}
    await Promise.all([this.waitOrKill(hud), this.waitOrKill(guide)]);
  }

  private waitOrKill(child: ChildProcessWithoutNullStreams | null): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        killTreeSync(child);
        resolve();
      }, 2_000);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private failPendingPrompts(): void {
    for (const waiter of this.pendingPrompts.values()) waiter(false);
    this.pendingPrompts.clear();
  }
}

/** Clean cross-OS terminal fallback when native Windows WPF companion is unavailable. */
export class TerminalLiveCompanion implements LiveCompanionHost {
  constructor(private readonly log: (line: string) => void = (line) => console.log(line)) {}

  async start(): Promise<void> {}
  setState(state: LiveSessionState, detail?: string): void {
    this.log(`[live:${state}] ${terminalSafeText(detail ?? "")}`);
  }
  setMode(mode: LiveMode, inputPolicy: ComputerInputPolicy): void {
    this.log(`[live] mode=${mode} policy=${inputPolicy}`);
  }
  showSay(text: string): void {
    this.log(`[neko] ${terminalSafeText(text)}`);
  }
  showStep(text: string, status: "running" | "done" | "preview" | "blocked" | "error"): void {
    this.log(`  [${status}] ${terminalSafeText(text)}`);
  }
  showGuide(annotation: LiveGuideAnnotation): void {
    this.log(`  [guide:${annotation.kind}] (${annotation.x},${annotation.y}) ${terminalSafeText(annotation.label)}`);
  }
  clearGuide(): void {
    this.log("  [guide] cleared");
  }
  setActiveWindow(): void {}
  setPinnedWindow(title: string | null): void {
    this.log(title ? `[live] pinned private window: ${terminalSafeText(title)}` : "[live] unpinned private window");
  }
  showTiming(timing: LiveStepTiming, source: "instant" | "planner"): void {
    const routeLabel = source === "instant" || timing.route === "instant"
      ? "instant"
      : timing.route === "slow"
        ? (timing.escalationReason ? `slow:${timing.escalationReason}` : "slow")
        : timing.route === "fast"
          ? "fast"
          : "planner";
    const parts = [routeLabel, `obs=${Math.round(timing.observeMs)}ms`];
    if (timing.firstTokenMs !== undefined) parts.push(`ttft=${Math.round(timing.firstTokenMs)}ms`);
    if (timing.execMs !== undefined) parts.push(`act=${Math.round(timing.execMs)}ms`);
    if (timing.readbackMs !== undefined) parts.push(`verify=${Math.round(timing.readbackMs)}ms`);
    this.log(`  [timing] ${parts.join(" ")}`);
  }
  moveAgentCursor(): void {}
  setDriveActive(): void {}
  setVoiceActive(active: boolean): void {
    this.log(`[live] voice=${active ? "on" : "off"}`);
  }
  setPartialTranscript(): void {}
  focusComposer(): void {}

  async requestApproval(request: LiveApprovalRequest, signal?: AbortSignal): Promise<boolean> {
    return this.askTerminal(`Confirm ${request.actionText}? (${request.reason})`, signal);
  }

  async requestConsent(disclosure: string, signal?: AbortSignal): Promise<boolean> {
    return this.askTerminal(disclosure, signal);
  }

  async dispose(): Promise<void> {}

  private async askTerminal(promptText: string, signal?: AbortSignal): Promise<boolean> {
    if (!process.stdin.isTTY || signal?.aborted) return false;
    const rl = createAsyncReadline({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await rl.question(`\n[neko live] ${terminalSafeText(promptText)}\nApprove? [y/N] `)).trim().toLowerCase();
      return answer === "y" || answer === "yes";
    } catch {
      return false;
    } finally {
      rl.close();
    }
  }
}
