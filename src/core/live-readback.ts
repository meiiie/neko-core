/**
 * Post-action read-back verification for Neko Live (`v2.2.0`).
 *
 * Compares pre-action and post-action `LiveObservation` frames using stable UIA element
 * identity (`runtimeId` or semantic key, never frame-local `@N` indices) to distinguish:
 * - `verified`: concrete action-appropriate evidence observed (or native UIA verification).
 * - `unchanged`: zero observable state change ("did nothing").
 * - `inconclusive`: ambiguous visual-only or canvas-only change (never blindly replay!).
 * - `outcome_unknown`: transport failed after dispatch (never retry blindly!).
 * - `takeover`: sensitive password/credential surface (never read back secret values!).
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import type { LiveCommand } from "./live-dsl.ts";
import type { LiveElementRef, LiveExecutionResult, LiveObservation } from "./live-ports.ts";

export type ReadbackVerdict =
  | "verified"
  | "unchanged"
  | "inconclusive"
  | "outcome_unknown"
  | "takeover";

export type ReadbackEvidence =
  | "target_state"
  | "window"
  | "elements"
  | "focus"
  | "text"
  | "pixels";

export interface LiveReadback {
  readonly verdict: ReadbackVerdict;
  readonly beforeFrameId: number;
  readonly afterFrameId: number;
  readonly evidence: readonly ReadbackEvidence[];
  readonly reasonCode: string;
  /** Non-sensitive diagnostic summary safe for planner feedback (never leaks field values). */
  readonly feedback: string;
}

/** Stable identity key for a UIA control across observations (never relies on frame-local `@N`). */
export function stableElementKey(el: LiveElementRef): string {
  if (el.runtimeId && el.runtimeId.length > 0) {
    return `rid:${el.runtimeId.join(".")}`;
  }
  const bx = Math.round(el.rect.x / 16);
  const by = Math.round(el.rect.y / 16);
  return `sem:${el.type}|${el.name.trim().toLowerCase()}|${bx},${by}`;
}

function focusedStableKey(obs: LiveObservation): string | null {
  if (obs.focusedRefId !== undefined) {
    const byId = obs.elements.find((el) => el.id === obs.focusedRefId);
    if (byId) return stableElementKey(byId);
  }
  const byFlag = obs.elements.find((el) => el.focused);
  return byFlag ? stableElementKey(byFlag) : null;
}

function elementSignatureSet(obs: LiveObservation): Set<string> {
  const out = new Set<string>();
  for (const el of obs.elements) {
    out.add(`${stableElementKey(el)}:${el.enabled ? "1" : "0"}:${el.verb}`);
  }
  return out;
}

function setsDiffer(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return true;
  for (const item of a) {
    if (!b.has(item)) return true;
  }
  return false;
}

function windowChanged(before: LiveObservation, after: LiveObservation): boolean {
  if (before.windowIdentity?.hwnd && after.windowIdentity?.hwnd) {
    if (before.windowIdentity.hwnd !== after.windowIdentity.hwnd) return true;
  } else if (before.windowHwnd && after.windowHwnd && before.windowHwnd !== after.windowHwnd) {
    return true;
  }
  return before.windowTitle !== after.windowTitle;
}

/** Assess whether a dispatched `LiveCommand` produced verifiable desktop state change. */
export function assessReadback(
  command: LiveCommand,
  before: LiveObservation,
  after: LiveObservation,
  execution: LiveExecutionResult,
  resolvedBefore?: LiveElementRef,
): LiveReadback {
  if (resolvedBefore?.isPassword) {
    return {
      verdict: "takeover",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence: [],
      reasonCode: "password_field_not_read_back",
      feedback: "Target is a protected password field; value is never read back automatically.",
    };
  }

  if (execution.outcomeUnknown) {
    return {
      verdict: "outcome_unknown",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence: [],
      reasonCode: "transport_outcome_unknown",
      feedback: "Action dispatch outcome is unknown after transport interruption; inspect fresh state and do NOT replay blindly.",
    };
  }

  if (!execution.ok) {
    return {
      verdict: "unchanged",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence: [],
      reasonCode: "execution_failed",
      feedback: "Action did not execute successfully; inspect current state and try a different control or method.",
    };
  }

  const evidence: ReadbackEvidence[] = [];
  if (execution.verified) evidence.push("target_state");
  if (windowChanged(before, after)) evidence.push("window");
  if (setsDiffer(elementSignatureSet(before), elementSignatureSet(after))) evidence.push("elements");
  if (focusedStableKey(before) !== focusedStableKey(after)) evidence.push("focus");
  if ((before.readableSummary ?? "") !== (after.readableSummary ?? "")) evidence.push("text");
  // Pixel change is only valid evidence when an actual screenshot image was captured on `after`.
  if (after.imageDataUrl && after.frameChanged) evidence.push("pixels");

  const hasStructuralEvidence = evidence.some((e) => e !== "pixels");
  const isTextEntry = command.op === "setvalue" || command.op === "type";

  if (isTextEntry) {
    if (evidence.includes("target_state") || evidence.includes("text") || evidence.includes("window") || evidence.includes("elements")) {
      return {
        verdict: "verified",
        beforeFrameId: before.frameId,
        afterFrameId: after.frameId,
        evidence,
        reasonCode: execution.verified ? "native_value_verified" : "text_change_observed",
        feedback: `Verified text update (${evidence.join(", ")}).`,
      };
    }
    if (evidence.includes("pixels")) {
      return {
        verdict: "inconclusive",
        beforeFrameId: before.frameId,
        afterFrameId: after.frameId,
        evidence,
        reasonCode: "text_visual_only",
        feedback: "Only visual pixels changed after text input (UIA text was unreadable or unchanged); verify on the fresh screenshot before continuing or declaring done.",
      };
    }
    return {
      verdict: "unchanged",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence,
      reasonCode: "text_not_observed",
      feedback: "Typed text produced no observable UIA or screen change; focus the target field or try setvalue on the exact control.",
    };
  }

  if (hasStructuralEvidence) {
    return {
      verdict: "verified",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence,
      reasonCode: execution.verified ? "native_state_verified" : "structural_change_observed",
      feedback: `Verified state transition (${evidence.join(", ")}).`,
    };
  }

  if (evidence.includes("pixels")) {
    const emptyUia = before.elements.length === 0 && after.elements.length === 0;
    return {
      verdict: "inconclusive",
      beforeFrameId: before.frameId,
      afterFrameId: after.frameId,
      evidence,
      reasonCode: emptyUia ? "canvas_visual_change" : "visual_only_no_uia_change",
      feedback: emptyUia
        ? "Canvas/custom app pixels changed with no UIA tree exposed; inspect the fresh screenshot to confirm effect without blindly repeating."
        : "Only pixels changed with no window, element, focus, or text change (could be cursor blink or animation); inspect fresh state before concluding or repeating.",
    };
  }

  return {
    verdict: "unchanged",
    beforeFrameId: before.frameId,
    afterFrameId: after.frameId,
    evidence,
    reasonCode: "did_nothing",
    feedback: "Action did nothing: no window, control tree, focus, text, or screen change was observed. Try a different control or approach.",
  };
}
