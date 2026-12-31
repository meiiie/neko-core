/**
 * Isolated Windows Live Capture + Governed Executor backed by a dedicated ResidentUiaHost.
 *
 * Key invariants:
 * - Owns its own `new ResidentUiaHost(script)` instance so frame-delta state and abort teardown
 *   never collide with the shared coding-agent computer tool host.
 * - Strictly enforces `computerNeedsInteraction(action, inputPolicy)` before dispatching.
 * - NEVER retries or falls back to a one-shot helper after an ambiguous transport failure on a
 *   mutating action (returns `outcomeUnknown: true` so LiveSession re-observes instead).
 * - Unlinks temporary screenshot files immediately after reading into memory.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { computerNeedsInteraction, type ComputerInputPolicy } from "../core/computer-input-policy.ts";
import { isDesktopMutatingLiveCommand, type LiveCommand, type LiveMode } from "../core/live-dsl.ts";
import type {
  LiveCapturePort,
  LiveElementRef,
  LiveExecutionResult,
  LiveExecutorPort,
  LiveObservation,
} from "../core/live-ports.ts";
import { ResidentUiaHost, type UiaRequest } from "../core/windows-uia-host.ts";

interface CaptureMeta {
  readonly viewWidth?: number;
  readonly viewHeight?: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly frameChanged: boolean;
}

export interface ParsedUiaSummary {
  readonly windowTitle: string;
  readonly elements: LiveElementRef[];
}

function parseUiaVerb(raw: string): LiveElementRef["verb"] | null {
  if (raw === "invoke" || raw === "setvalue" || raw === "toggle" || raw === "needs_interaction") return raw;
  return null;
}

/** Parse compact `resident-uia.ps1` list output into frame-bound `@1..@N` LiveElementRef items. */
export function parseUiaListOutput(raw: string): ParsedUiaSummary {
  let windowTitle = "";
  const elements: LiveElementRef[] = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("WINDOW: ")) {
      windowTitle = line.slice("WINDOW: ".length).trim();
      continue;
    }
    const match = line.match(/^\[([^\]]+)\]\s+'(.*)'\s+\((invoke|setvalue|toggle|needs_interaction)\)\s+->\s+(-?\d+),(-?\d+)$/);
    if (!match) continue;
    const type = match[1];
    const name = match[2];
    const verb = parseUiaVerb(match[3]);
    if (!verb) continue;
    const cx = Number.parseInt(match[4], 10);
    const cy = Number.parseInt(match[5], 10);
    const width = type === "Edit" || type === "Document" ? 240 : 120;
    const height = type === "Document" ? 120 : 32;
    elements.push({
      id: elements.length + 1,
      type,
      name,
      verb,
      rect: {
        x: Math.round(cx - width / 2),
        y: Math.round(cy - height / 2),
        width,
        height,
      },
      enabled: true,
      windowTitle: windowTitle || undefined,
    });
  }
  return { windowTitle, elements };
}

/** Parse `resident-uia.ps1` screenshot metadata line (`view=WxH screen=SWxSH origin=OX,OY ... delta=...`). */
export function parseScreenshotMeta(raw: string): CaptureMeta {
  const viewMatch = raw.match(/\bview=(\d+)x(\d+)/);
  const screenMatch = raw.match(/\bscreen=(\d+)x(\d+)/);
  const originMatch = raw.match(/\borigin=(-?\d+),(-?\d+)/);
  const deltaMatch = raw.match(/\bdelta=([^\s]+)/);
  const delta = deltaMatch ? deltaMatch[1].toLowerCase() : "baseline";
  const unchanged = delta === "unchanged" || delta === "0%" || delta === "0.0%";
  return {
    viewWidth: viewMatch ? Number.parseInt(viewMatch[1], 10) : undefined,
    viewHeight: viewMatch ? Number.parseInt(viewMatch[2], 10) : undefined,
    screenWidth: screenMatch ? Number.parseInt(screenMatch[1], 10) : 1920,
    screenHeight: screenMatch ? Number.parseInt(screenMatch[2], 10) : 1080,
    originX: originMatch ? Number.parseInt(originMatch[1], 10) : 0,
    originY: originMatch ? Number.parseInt(originMatch[2], 10) : 0,
    frameChanged: !unchanged,
  };
}

export class WindowsLiveComputer implements LiveCapturePort, LiveExecutorPort {
  private readonly host: ResidentUiaHost;
  private frameCounter = 0;

  constructor(private readonly residentScriptPath: string) {
    this.host = new ResidentUiaHost(residentScriptPath);
  }

  async observe(options: { includeImage: boolean; signal?: AbortSignal }): Promise<LiveObservation> {
    const frameId = ++this.frameCounter;
    let windowTitle = "";
    let elements: LiveElementRef[] = [];
    let readableSummary = "";

    try {
      const listResp = await this.host.request(
        { action: "list", max: 80, inputPolicy: "background" },
        12_000,
        options.signal,
      );
      if (listResp.ok && listResp.output) {
        const parsed = parseUiaListOutput(listResp.output);
        windowTitle = parsed.windowTitle;
        elements = parsed.elements;
      }
    } catch {
      // Window may be minimized or transitioning; proceed with screenshot if enabled.
    }

    try {
      const readResp = await this.host.request(
        { action: "read", max: 40, inputPolicy: "background" },
        8_000,
        options.signal,
      );
      if (readResp.ok && readResp.output) {
        readableSummary = readResp.output.trim().slice(0, 1200);
      }
    } catch { /* best-effort readable summary */ }

    let meta: CaptureMeta = {
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
      frameChanged: true,
    };
    let imageDataUrl: string | undefined;

    if (options.includeImage) {
      const capturePath = join(tmpdir(), `neko_live_${process.pid}_${frameId}_${Date.now()}.gif`);
      try {
        const shotResp = await this.host.request(
          { action: "screenshot", capturePath, width: 768, inputPolicy: "background" },
          15_000,
          options.signal,
        );
        if (shotResp.ok && shotResp.output) {
          meta = parseScreenshotMeta(shotResp.output);
          if (existsSync(capturePath)) {
            const bytes = readFileSync(capturePath);
            if (bytes.length > 0 && bytes.length <= 1_500_000) {
              imageDataUrl = `data:image/gif;base64,${bytes.toString("base64")}`;
            }
          }
        }
      } finally {
        try { rmSync(capturePath, { force: true }); } catch {}
      }
    }

    return {
      frameId,
      capturedAt: Date.now(),
      windowTitle,
      screenWidth: meta.screenWidth,
      screenHeight: meta.screenHeight,
      originX: meta.originX,
      originY: meta.originY,
      viewWidth: meta.viewWidth,
      viewHeight: meta.viewHeight,
      elements,
      readableSummary: readableSummary || undefined,
      imageDataUrl,
      frameChanged: meta.frameChanged,
    };
  }

  async execute(
    command: LiveCommand,
    observation: LiveObservation,
    options: { mode: LiveMode; inputPolicy: ComputerInputPolicy; signal?: AbortSignal },
  ): Promise<LiveExecutionResult> {
    const mapped = this.toResidentRequest(command, observation, options.inputPolicy);
    if (!mapped.ok) {
      return { ok: false, mutated: false, detail: mapped.error };
    }
    const refusal = computerNeedsInteraction(mapped.request.action, options.inputPolicy);
    if (refusal) {
      return { ok: false, mutated: false, detail: refusal };
    }

    const mutating = isDesktopMutatingLiveCommand(command);
    try {
      const response = await this.host.request(mapped.request, 15_000, options.signal);
      if (!response.ok) {
        return {
          ok: false,
          mutated: false,
          detail: response.error || `computer ${mapped.request.action} failed`,
        };
      }
      return {
        ok: true,
        mutated: mutating,
        detail: (response.output ?? "ok").trim().slice(0, 280),
        targetRect: mapped.targetRect,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Never blindly retry a mutating command after a transport interruption or timeout.
      return {
        ok: false,
        mutated: false,
        outcomeUnknown: mutating,
        detail: message,
      };
    }
  }

  async dispose(): Promise<void> {
    await this.host.dispose();
  }

  private toResidentRequest(
    command: LiveCommand,
    observation: LiveObservation,
    inputPolicy: ComputerInputPolicy,
  ): { ok: true; request: UiaRequest; targetRect?: LiveElementRef["rect"] } | { ok: false; error: string } {
    const resolveRef = (id: number) => observation.elements.find((el) => el.id === id);

    switch (command.op) {
      case "wait":
        return { ok: true, request: { action: "wait", durationMs: command.ms, inputPolicy: "background" } };

      case "invoke": {
        if (command.target.kind === "ref") {
          const el = resolveRef(command.target.id);
          if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
          return {
            ok: true,
            targetRect: el.rect,
            request: { action: "invoke", name: el.name, window: el.windowTitle, presence: false, inputPolicy },
          };
        }
        return {
          ok: true,
          request: { action: "invoke", name: command.target.name, window: command.target.window, presence: false, inputPolicy },
        };
      }

      case "setvalue": {
        if (command.target.kind === "ref") {
          const el = resolveRef(command.target.id);
          if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
          return {
            ok: true,
            targetRect: el.rect,
            request: { action: "setvalue", name: el.name, value: command.value, window: el.windowTitle, presence: false, inputPolicy },
          };
        }
        return {
          ok: true,
          request: { action: "setvalue", name: command.target.name, value: command.value, window: command.target.window, presence: false, inputPolicy },
        };
      }

      case "toggle": {
        if (command.target.kind === "ref") {
          const el = resolveRef(command.target.id);
          if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
          return {
            ok: true,
            targetRect: el.rect,
            request: { action: "toggle", name: el.name, window: el.windowTitle, presence: false, inputPolicy },
          };
        }
        return {
          ok: true,
          request: { action: "toggle", name: command.target.name, window: command.target.window, presence: false, inputPolicy },
        };
      }

      case "click":
        return {
          ok: true,
          request: { action: "click", x: command.x, y: command.y, presence: false, inputPolicy },
        };

      case "click_ref": {
        const el = resolveRef(command.refId);
        if (!el) return { ok: false, error: `element @${command.refId} not found in frame ${observation.frameId}` };
        return {
          ok: true,
          targetRect: el.rect,
          request: {
            action: "click",
            x: Math.round(el.rect.x + el.rect.width / 2),
            y: Math.round(el.rect.y + el.rect.height / 2),
            window: el.windowTitle,
            presence: false,
            inputPolicy,
          },
        };
      }

      case "type": {
        let name: string | undefined;
        let window: string | undefined;
        let targetRect: LiveElementRef["rect"] | undefined;
        if (command.target?.kind === "ref") {
          const el = resolveRef(command.target.id);
          if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
          name = el.name;
          window = el.windowTitle;
          targetRect = el.rect;
        } else if (command.target?.kind === "name") {
          name = command.target.name;
          window = command.target.window;
        }
        return {
          ok: true,
          targetRect,
          request: { action: "type", text: command.text, name, window, presence: false, inputPolicy },
        };
      }

      case "press":
        return {
          ok: true,
          request: { action: "key", keys: command.keys, presence: false, inputPolicy },
        };

      case "scroll":
        return {
          ok: true,
          request: { action: "scroll", direction: command.direction, amount: command.amount, presence: false, inputPolicy },
        };

      default:
        return { ok: false, error: `unsupported executor op: ${command.op}` };
    }
  }
}

/** Explicit non-Windows fallback that preserves safety and explains OS limits clearly. */
export class UnsupportedPlatformLiveComputer implements LiveCapturePort, LiveExecutorPort {
  private frameCounter = 0;

  async observe(): Promise<LiveObservation> {
    return {
      frameId: ++this.frameCounter,
      capturedAt: Date.now(),
      windowTitle: `${process.platform} terminal`,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
      elements: [],
      readableSummary: `Native desktop live observation is currently supported on Windows 11. Current OS: ${process.platform}.`,
      frameChanged: true,
    };
  }

  async execute(): Promise<LiveExecutionResult> {
    return {
      ok: false,
      mutated: false,
      detail: `Native desktop live execution is Windows-only in v2.1.0 (current OS: ${process.platform}). Use dry-run or terminal tools.`,
    };
  }

  async dispose(): Promise<void> {}
}
