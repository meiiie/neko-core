/**
 * Isolated Windows Live Capture + Governed Executor backed by a dedicated ResidentUiaHost (`v2.2.0`).
 *
 * Key invariants:
 * - Owns its own `new ResidentUiaHost(script)` instance so frame-delta state and abort teardown
 *   never collide with the shared coding-agent computer tool host.
 * - Uses opt-in structured JSON `geometry` (`includeGeometry: true`) for exact pixel rectangles,
 *   native `{ hwnd, pid, processStart }` window identity, `runtimeId` targeting, `IsPassword`,
 *   `IsEnabled`, and `HasKeyboardFocus` — NEVER fabricating missing geometry rectangles.
 * - Captures crisp 1280px JPEG (`q=75`, privacy masks applied before resizing) for normal Live turns,
 *   and omits desktop screenshots completely in Private App scope (UIA-only isolation).
 * - Semantic Live commands (`invoke`/`setvalue`/`toggle`) pass `runtimeId`, bound window identity,
 *   and `noPhysicalFallback: true` so they NEVER silently degrade into wildcard matches or mouse clicks.
 * - NEVER retries or falls back to a one-shot helper after an ambiguous transport failure on a
 *   mutating action (returns `outcomeUnknown: true` so LiveSession re-observes instead).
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
  LiveRect,
  LiveWindowIdentity,
} from "../core/live-ports.ts";
import {
  ResidentUiaHost,
  type UiaGeometryPayload,
  type UiaRequest,
} from "../core/windows-uia-host.ts";
import { isBool, isJsonNumber, isText } from "../shared/wire.ts";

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

export interface ParsedUiaGeometryResult {
  readonly windowIdentity: LiveWindowIdentity;
  readonly windowTitle: string;
  readonly windowRect?: LiveRect;
  readonly focusedRefId?: number;
  readonly truncated: boolean;
  readonly elements: LiveElementRef[];
}

function parseUiaVerb(raw: string): LiveElementRef["verb"] | null {
  if (raw === "invoke" || raw === "setvalue" || raw === "toggle" || raw === "needs_interaction") return raw;
  return null;
}

function toFinitePositiveRect(raw: readonly number[] | null | undefined): LiveRect | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const [x, y, width, height] = raw;
  if (!isJsonNumber(x) || !isJsonNumber(y) || !isJsonNumber(width) || !isJsonNumber(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function toRuntimeId(raw: readonly number[] | undefined): readonly number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const nums: number[] = [];
  for (const item of raw) {
    if (!isJsonNumber(item) || !Number.isInteger(item)) return undefined;
    nums.push(item);
  }
  return nums;
}

/** Strictly parse opt-in structured JSON `geometry` from `resident-uia.ps1` (fails closed on malformed payloads). */
export function parseUiaGeometry(payload: UiaGeometryPayload | undefined): ParsedUiaGeometryResult | null {
  if (!payload || payload.version !== 1 || !payload.window || !Array.isArray(payload.elements)) {
    return null;
  }
  const win = payload.window;
  if (!isText(win.title) || !isText(win.hwnd) || !isJsonNumber(win.pid)) {
    return null;
  }
  const windowRect = toFinitePositiveRect(win.rect);
  const windowIdentity: LiveWindowIdentity = {
    hwnd: win.hwnd,
    pid: win.pid,
    processStart: isText(win.processStart) ? win.processStart : "",
    title: win.title,
    rect: windowRect,
  };

  const elements: LiveElementRef[] = [];
  let focusedRefId: number | undefined;
  for (const rawEl of payload.elements) {
    if (!rawEl || !isJsonNumber(rawEl.id) || !isText(rawEl.type) || !isText(rawEl.name)) {
      return null;
    }
    const verb = parseUiaVerb(rawEl.verb);
    const rect = toFinitePositiveRect(rawEl.rect);
    // Fail closed: never fabricate missing or non-positive geometry rectangles.
    if (!verb || !rect) continue;
    if (!isBool(rawEl.enabled) || !isBool(rawEl.password)) return null;
    const focused = rawEl.focused === true;
    const el: LiveElementRef = {
      id: elements.length + 1,
      runtimeId: toRuntimeId(rawEl.runtimeId),
      type: rawEl.type,
      name: rawEl.name,
      verb,
      rect,
      enabled: rawEl.enabled,
      isPassword: rawEl.password,
      focused,
      windowTitle: win.title || undefined,
    };
    if (focused && focusedRefId === undefined) focusedRefId = el.id;
    elements.push(el);
  }

  return {
    windowIdentity,
    windowTitle: win.title,
    windowRect,
    focusedRefId,
    truncated: payload.truncated === true,
    elements,
  };
}

/** Legacy parser retained for backwards-compatible callers and tests (`resident-uia.ps1` text output). */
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
  const deltaRaw = deltaMatch ? deltaMatch[1].toLowerCase() : "baseline";
  let unchanged = deltaRaw === "unchanged";
  if (!unchanged && deltaRaw.endsWith("%")) {
    const pct = Number.parseFloat(deltaRaw.slice(0, -1));
    if (Number.isFinite(pct) && pct === 0) unchanged = true;
  }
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

export type ResidentLiveRequestMapping =
  | { readonly ok: true; readonly request: UiaRequest; readonly targetRect?: LiveElementRef["rect"] }
  | { readonly ok: false; readonly error: string };

/**
 * Pure mapper from a validated LiveCommand to a resident-uia request with 3-tier non-hijacking input:
 * 1. Semantic UIA (`invoke`/`toggle`) first — even when the planner emits `click_ref` on a UIA control.
 * 2. Semantic UIA `ScrollPattern` with cursor-preserving wheel fallback (`inputBackend: "preserve"`) for `scroll`.
 * 3. Cursor-preserving tagged click (`inputBackend: "preserve"`) for raw pixel `click` or non-UIA controls.
 */
export function buildResidentLiveRequest(
  command: LiveCommand,
  observation: LiveObservation,
  inputPolicy: ComputerInputPolicy,
  privateWindow: LiveWindowIdentity | null,
): ResidentLiveRequestMapping {
  const resolveRef = (id: number) => observation.elements.find((el) => el.id === id);
  const bound = privateWindow ?? observation.windowIdentity ?? null;
  const boundFields: Partial<UiaRequest> = bound?.hwnd
    ? {
        targetHwnd: bound.hwnd,
        targetPid: bound.pid,
        targetProcessStart: bound.processStart,
        strictPrivate: Boolean(privateWindow),
      }
    : { strictPrivate: Boolean(privateWindow) };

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
          request: {
            action: "invoke",
            name: el.name,
            runtimeId: el.runtimeId,
            window: el.windowTitle,
            presence: false,
            noPhysicalFallback: true,
            inputPolicy,
            ...boundFields,
          },
        };
      }
      return {
        ok: true,
        request: {
          action: "invoke",
          name: command.target.name,
          window: privateWindow ? undefined : command.target.window,
          presence: false,
          noPhysicalFallback: true,
          inputPolicy,
          ...boundFields,
        },
      };
    }

    case "setvalue": {
      if (command.target.kind === "ref") {
        const el = resolveRef(command.target.id);
        if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
        return {
          ok: true,
          targetRect: el.rect,
          request: {
            action: "setvalue",
            name: el.name,
            runtimeId: el.runtimeId,
            value: command.value,
            window: el.windowTitle,
            presence: false,
            inputPolicy,
            ...boundFields,
          },
        };
      }
      return {
        ok: true,
        request: {
          action: "setvalue",
          name: command.target.name,
          value: command.value,
          window: privateWindow ? undefined : command.target.window,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };
    }

    case "toggle": {
      if (command.target.kind === "ref") {
        const el = resolveRef(command.target.id);
        if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
        return {
          ok: true,
          targetRect: el.rect,
          request: {
            action: "toggle",
            name: el.name,
            runtimeId: el.runtimeId,
            window: el.windowTitle,
            presence: false,
            inputPolicy,
            ...boundFields,
          },
        };
      }
      return {
        ok: true,
        request: {
          action: "toggle",
          name: command.target.name,
          window: privateWindow ? undefined : command.target.window,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };
    }

    case "click":
      return {
        ok: true,
        request: {
          action: "click",
          x: command.x,
          y: command.y,
          inputBackend: "preserve",
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };

    case "click_ref": {
      const el = resolveRef(command.refId);
      if (!el) return { ok: false, error: `element @${command.refId} not found in frame ${observation.frameId}` };
      if (el.verb === "invoke") {
        return {
          ok: true,
          targetRect: el.rect,
          request: {
            action: "invoke",
            name: el.name,
            runtimeId: el.runtimeId,
            window: el.windowTitle,
            presence: false,
            noPhysicalFallback: true,
            inputPolicy,
            ...boundFields,
          },
        };
      }
      if (el.verb === "toggle") {
        return {
          ok: true,
          targetRect: el.rect,
          request: {
            action: "toggle",
            name: el.name,
            runtimeId: el.runtimeId,
            window: el.windowTitle,
            presence: false,
            inputPolicy,
            ...boundFields,
          },
        };
      }
      return {
        ok: true,
        targetRect: el.rect,
        request: {
          action: "click",
          x: Math.round(el.rect.x + el.rect.width / 2),
          y: Math.round(el.rect.y + el.rect.height / 2),
          inputBackend: "preserve",
          window: el.windowTitle,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };
    }

    case "type": {
      let targetName: string | undefined;
      let targetRect: LiveElementRef["rect"] | undefined;
      if (command.target?.kind === "ref") {
        const el = resolveRef(command.target.id);
        if (!el) return { ok: false, error: `element @${command.target.id} not found in frame ${observation.frameId}` };
        targetName = el.name;
        targetRect = el.rect;
      } else if (command.target?.kind === "name") {
        targetName = command.target.name;
      }
      return {
        ok: true,
        targetRect,
        request: {
          action: "type",
          name: targetName,
          text: command.text,
          window: privateWindow ? undefined : observation.windowTitle,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };
    }

    case "press":
      return {
        ok: true,
        request: {
          action: "key",
          keys: command.keys,
          window: privateWindow ? undefined : observation.windowTitle,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };

    case "scroll":
      return {
        ok: true,
        request: {
          action: "scroll",
          direction: command.direction,
          amount: command.amount,
          inputBackend: "preserve",
          window: privateWindow ? undefined : observation.windowTitle,
          presence: false,
          inputPolicy,
          ...boundFields,
        },
      };

    default:
      return { ok: false, error: `command '${command.op}' is not a desktop execution operation` };
  }
}

export class WindowsLiveComputer implements LiveCapturePort, LiveExecutorPort {
  private readonly host: ResidentUiaHost;
  private frameCounter = 0;

  constructor(private readonly residentScriptPath: string) {
    this.host = new ResidentUiaHost(residentScriptPath);
  }

  /** Resolve a literal `--private` window selector once into a strict `{ hwnd, pid, processStart }` binding. */
  async resolvePrivateWindow(selector: string, signal?: AbortSignal): Promise<LiveWindowIdentity> {
    const clean = selector.trim();
    if (!clean) throw new Error("Private window selector cannot be empty");
    const resp = await this.host.request(
      {
        action: "list",
        window: clean,
        max: 1,
        includeGeometry: true,
        strictWindowMatch: true,
        inputPolicy: "background",
      },
      12_000,
      signal,
    );
    if (!resp.ok) {
      throw new Error(resp.error || `Failed to bind private window "${clean}"`);
    }
    const parsed = parseUiaGeometry(resp.geometry);
    if (!parsed || !parsed.windowIdentity.hwnd) {
      throw new Error(`Could not resolve native window identity for "${clean}"`);
    }
    return parsed.windowIdentity;
  }

  async observe(options: {
    includeImage: boolean;
    privateWindow?: LiveWindowIdentity | null;
    signal?: AbortSignal;
  }): Promise<LiveObservation> {
    const frameId = ++this.frameCounter;
    const priv = options.privateWindow ?? null;
    let windowTitle = priv?.title ?? "";
    let windowIdentity: LiveWindowIdentity | undefined = priv ?? undefined;
    let windowRect: LiveRect | undefined = priv?.rect;
    let focusedRefId: number | undefined;
    let truncated = false;
    let elements: LiveElementRef[] = [];
    let readableSummary = "";

    const boundWindowFields = priv
      ? {
          targetHwnd: priv.hwnd,
          targetPid: priv.pid,
          targetProcessStart: priv.processStart,
        }
      : {};

    const listResp = await this.host.request(
      {
        action: "list",
        max: 120,
        includeGeometry: true,
        inputPolicy: "background",
        ...boundWindowFields,
      },
      12_000,
      options.signal,
    );
    if (!listResp.ok) {
      if (priv) {
        throw new Error(listResp.error || `Pinned private window "${priv.title}" is no longer available`);
      }
    } else {
      const geo = parseUiaGeometry(listResp.geometry);
      if (geo) {
        windowTitle = geo.windowTitle;
        windowIdentity = geo.windowIdentity;
        windowRect = geo.windowRect;
        focusedRefId = geo.focusedRefId;
        truncated = geo.truncated;
        elements = geo.elements;
      }
      // Fail closed if requested structured geometry is missing or malformed (do NOT fabricate boxes).
    }

    try {
      const readResp = await this.host.request(
        {
          action: "read",
          max: 40,
          inputPolicy: "background",
          ...boundWindowFields,
        },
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
      frameChanged: false,
    };
    let imageDataUrl: string | undefined;
    let historyThumbnailDataUrl: string | undefined;

    // Private App mode stays UIA-only to prevent overlapping desktop windows from leaking into screenshots.
    if (options.includeImage && !priv) {
      const stamp = `${process.pid}_${frameId}_${Date.now()}`;
      const capturePath = join(tmpdir(), `neko_live_${stamp}.jpg`);
      const thumbPath = join(tmpdir(), `neko_live_${stamp}_thumb.jpg`);
      try {
        const shotResp = await this.host.request(
          {
            action: "screenshot",
            capturePath,
            width: 1280,
            jpegQuality: 75,
            thumbPath,
            thumbWidth: 512,
            inputPolicy: "background",
          },
          15_000,
          options.signal,
        );
        if (shotResp.ok && shotResp.output) {
          meta = parseScreenshotMeta(shotResp.output);
          if (existsSync(capturePath)) {
            const bytes = readFileSync(capturePath);
            if (bytes.length > 0 && bytes.length <= 1_500_000) {
              imageDataUrl = `data:image/jpeg;base64,${bytes.toString("base64")}`;
            }
          }
          if (existsSync(thumbPath)) {
            const tBytes = readFileSync(thumbPath);
            if (tBytes.length > 0 && tBytes.length <= 150_000) {
              historyThumbnailDataUrl = `data:image/jpeg;base64,${tBytes.toString("base64")}`;
            }
          }
        }
      } finally {
        try { rmSync(capturePath, { force: true }); } catch {}
        try { rmSync(thumbPath, { force: true }); } catch {}
      }
    }

    return {
      frameId,
      capturedAt: Date.now(),
      windowTitle,
      windowHwnd: windowIdentity?.hwnd,
      windowIdentity,
      windowRect,
      screenWidth: meta.screenWidth,
      screenHeight: meta.screenHeight,
      originX: meta.originX,
      originY: meta.originY,
      viewWidth: meta.viewWidth,
      viewHeight: meta.viewHeight,
      focusedRefId,
      truncated,
      privateScope: Boolean(priv),
      elements,
      readableSummary: readableSummary || undefined,
      imageDataUrl,
      historyThumbnailDataUrl,
      frameChanged: imageDataUrl ? meta.frameChanged : false,
    };
  }

  async execute(
    command: LiveCommand,
    observation: LiveObservation,
    options: {
      mode: LiveMode;
      inputPolicy: ComputerInputPolicy;
      privateWindow?: LiveWindowIdentity | null;
      signal?: AbortSignal;
    },
  ): Promise<LiveExecutionResult> {
    const mapped = buildResidentLiveRequest(command, observation, options.inputPolicy, options.privateWindow ?? null);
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
      const detail = (response.output ?? "ok").trim().slice(0, 280);
      const verified = /\b(?:set|toggled)\+VERIFIED\b/.test(detail);
      return {
        ok: true,
        mutated: mutating,
        verified,
        detail,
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
}

/** Graceful cross-OS placeholder so macOS/Linux hosts run dry-run/guide cleanly without crashing. */
export class UnsupportedPlatformLiveComputer implements LiveCapturePort, LiveExecutorPort {
  private frameCounter = 0;

  async observe(): Promise<LiveObservation> {
    return {
      frameId: ++this.frameCounter,
      capturedAt: Date.now(),
      windowTitle: `Terminal (${process.platform})`,
      screenWidth: 1440,
      screenHeight: 900,
      originX: 0,
      originY: 0,
      elements: [],
      frameChanged: false,
    };
  }

  async execute(command: LiveCommand): Promise<LiveExecutionResult> {
    return {
      ok: false,
      mutated: false,
      detail: `Native desktop execution for '${command.op}' is currently implemented for Windows 11.`,
    };
  }

  async dispose(): Promise<void> {}
}
