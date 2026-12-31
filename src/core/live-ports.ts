/**
 * Hexagonal port interfaces for Neko Live (`v2.1.0`).
 * Pure core domain contracts: adapters implement Windows companion HUD, Guide canvas,
 * isolated ResidentUiaHost capture/execution, and optional browser/OS ASR bridges.
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import type { ComputerInputPolicy } from "./computer-input-policy.ts";
import type { LiveCommand, LiveMode } from "./live-dsl.ts";

export interface LiveRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LiveElementRef {
  readonly id: number;
  readonly type: string;
  readonly name: string;
  readonly verb: "invoke" | "setvalue" | "toggle" | "needs_interaction";
  readonly rect: LiveRect;
  readonly enabled: boolean;
  readonly isPassword?: boolean;
  readonly windowTitle?: string;
}

export interface LiveObservation {
  readonly frameId: number;
  readonly capturedAt: number;
  readonly windowTitle: string;
  readonly windowHwnd?: string;
  readonly windowRect?: LiveRect;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly viewWidth?: number;
  readonly viewHeight?: number;
  readonly focusedRefId?: number;
  readonly modalActive?: boolean;
  readonly elements: readonly LiveElementRef[];
  readonly readableSummary?: string;
  /** Optional sanitized screenshot data URL (omitted when unchanged or vision disabled). */
  readonly imageDataUrl?: string;
  readonly frameChanged: boolean;
}

export interface LiveExecutionResult {
  readonly ok: boolean;
  readonly mutated: boolean;
  /** True when the transport failed after dispatch so desktop state is uncertain (never retry!). */
  readonly outcomeUnknown?: boolean;
  readonly detail: string;
  readonly targetRect?: LiveRect;
}

export type LiveSessionState =
  | "idle"
  | "observing"
  | "streaming"
  | "awaiting-approval"
  | "executing"
  | "verifying"
  | "paused"
  | "stopped"
  | "completed"
  | "failed";

export interface LiveGuideAnnotation {
  readonly kind: "highlight" | "arrow";
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly x2?: number;
  readonly y2?: number;
  readonly label: string;
  readonly stepNumber?: number;
}

export interface LiveApprovalRequest {
  readonly requestId: string;
  readonly actionText: string;
  readonly reason: string;
  readonly frameId: number;
  readonly generation: number;
  readonly mode: LiveMode;
}

export interface LiveCapturePort {
  observe(options: { includeImage: boolean; signal?: AbortSignal }): Promise<LiveObservation>;
}

export interface LiveExecutorPort {
  execute(
    command: LiveCommand,
    observation: LiveObservation,
    options: { mode: LiveMode; inputPolicy: ComputerInputPolicy; signal?: AbortSignal },
  ): Promise<LiveExecutionResult>;
}

export interface LiveCompanionPort {
  setState(state: LiveSessionState, detail?: string): void;
  setMode(mode: LiveMode, inputPolicy: ComputerInputPolicy): void;
  showSay(text: string): void;
  showStep(text: string, status: "running" | "done" | "preview" | "blocked" | "error"): void;
  showGuide(annotation: LiveGuideAnnotation): void;
  clearGuide(): void;
  setActiveWindow(title: string, rect?: LiveRect): void;
  moveAgentCursor(x: number, y: number, label: string, pulse?: boolean): void;
  requestApproval(request: LiveApprovalRequest, signal?: AbortSignal): Promise<boolean>;
  requestConsent(disclosure: string, signal?: AbortSignal): Promise<boolean>;
}
