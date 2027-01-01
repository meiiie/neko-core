/**
 * Pure deterministic safety gate for Neko Live (`v2.1.0`).
 *
 * Enforces five explicit outcomes (`allow | ask | deny | observe | takeover`):
 * - Mode ceilings (`guide`, `dry-run`, `background`, `drive`) intersected with trusted
 *   `ComputerInputPolicy` (`background` default can NEVER be widened by mode or `--yolo`).
 * - Frame and generation staleness checks (`observe`).
 * - Human-takeover boundaries on passwords, OTPs, CAPTCHA, and Windows Security prompts (`takeover`).
 * - Always-ask confirmation on logins, payments, outbound sends/submits, destructive actions,
 *   window/tab closes (`Alt+F4`, `Ctrl+W`, `Ctrl+Q`, `Ctrl+F4`), and ambiguous Enter submits (`ask`).
 *   Always-ask decisions are NEVER bypassed by `mode=auto` or `--yolo`.
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import type { ComputerInputPolicy } from "./computer-input-policy.ts";
import {
  isDesktopMutatingLiveCommand,
  isGuideLiveCommand,
  isPhysicalLiveCommand,
  type LiveCommand,
  type LiveMode,
} from "./live-dsl.ts";
import type { LiveElementRef } from "./live-ports.ts";

export type LiveDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "ask"; readonly reason: string; readonly category: LiveRiskCategory }
  | { readonly kind: "deny"; readonly reason: string }
  | { readonly kind: "observe"; readonly reason: string }
  | { readonly kind: "takeover"; readonly reason: string };

export type LiveRiskCategory =
  | "close_window"
  | "authentication"
  | "payment"
  | "destructive"
  | "outbound_send"
  | "ambiguous_submit";

export interface LiveSafetyContext {
  readonly mode: LiveMode;
  readonly inputPolicy: ComputerInputPolicy;
  readonly frameId: number;
  readonly currentFrameId: number;
  readonly generation: number;
  readonly currentGeneration: number;
  readonly windowTitle: string;
  readonly windowHwnd?: string;
  readonly scopeGeneration?: number;
  readonly modalActive?: boolean;
  readonly resolvedElement?: LiveElementRef;
  /** Optional single-use approval token bound to the exact command + frame + generation + scope. */
  readonly approvedFingerprint?: string;
}

const CLOSE_WINDOW_CHORDS = new Set([
  "ALT+F4",
  "CTRL+W",
  "CONTROL+W",
  "CTRL+Q",
  "CONTROL+Q",
  "CTRL+F4",
  "CONTROL+F4",
  "CTRL+SHIFT+W",
  "CONTROL+SHIFT+W",
  "CMD+Q",
  "CMD+W",
  "META+Q",
  "META+W",
]);

const DESTRUCTIVE_CHORDS = new Set([
  "SHIFT+DELETE",
  "SHIFT+DEL",
]);

const TAKEOVER_SECRET_PATTERN = /\b(?:password|passcode|passphrase|pin\s*code|otp|one[\s-]*time|2fa|mfa|captcha|recaptcha|turnstile|cvv|cvc|card\s*number|credit\s*card|security\s*code|windows\s*security|credentialuibroker|1password|bitwarden|keepass|dashlane|lastpass|proton\s*pass|mat\s*khau|ma\s*xac\s*thuc|ma\s*otp|so\s*the)\b/i;

const AUTH_TRANSITION_PATTERN = /\b(?:sign\s*in|log\s*in|login|signin|authenticate|authorize|grant\s*access|oauth|consent|dang\s*nhap|xac\s*thuc|uy\s*quyen)\b/i;

const PAYMENT_PATTERN = /\b(?:pay\b|pay\s+now|checkout|purchase|buy\s+now|place\s+order|confirm\s+order|transfer\s+money|wire\s+transfer|billing|subscribe|thanh\s*toan|chuyen\s*khoan|dat\s*hang|mua\s*ngay|nap\s*tien)\b/i;

const DESTRUCTIVE_PATTERN = /\b(?:delete|remove|erase|purge|wipe|format|uninstall|reset\s+all|destroy|drop\s+table|overwrite|empty\s+trash|permanently|xoa\b|xoa\s+vinh\s*vien|go\s+cai\s*dat|ghi\s*de|khoi\s+phuc\s+goc)\b/i;

const OUTBOUND_SEND_PATTERN = /\b(?:send\b|send\s+message|send\s+email|submit|publish|post\b|tweet|reply\s+all|share\s+publicly|confirm\s+and\s+send|gui\b|gui\s+tin|gui\s+mail|nop\b|dang\s+bai|cong\s+bo)\b/i;

const CLOSE_BUTTON_PATTERN = /\b(?:close\s+window|close\s+tab|exit\s+app|quit\b|shut\s*down|restart\s+pc|dong\s+cua\s*so|thoat\b)\b/i;

const AMBIGUOUS_SUBMIT_LABEL_PATTERN = /\b(?:continue|confirm|ok|yes|apply|next|xac\s*nhan|tiep\s*tuc|dong\s*y)\b/i;

function foldDiacritics(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase();
}

function normalizeChord(raw: string): string {
  const parts = raw
    .toUpperCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const modifiers: string[] = [];
  const rest: string[] = [];
  for (const part of parts) {
    if (part === "CONTROL") modifiers.push("CTRL");
    else if (part === "CTRL" || part === "ALT" || part === "SHIFT" || part === "CMD" || part === "META" || part === "WIN") {
      modifiers.push(part);
    } else {
      rest.push(part);
    }
  }
  const uniqueMods = [...new Set(modifiers)].sort();
  return [...uniqueMods, ...rest].join("+");
}

function targetTextForInspection(command: LiveCommand, element?: LiveElementRef): string {
  const parts: string[] = [];
  if (element) {
    parts.push(element.type, element.name);
    if (element.windowTitle) parts.push(element.windowTitle);
  }
  switch (command.op) {
    case "invoke":
    case "toggle":
      if (command.target.kind === "name") {
        parts.push(command.target.name);
        if (command.target.window) parts.push(command.target.window);
      }
      break;
    case "setvalue":
      if (command.target.kind === "name") {
        parts.push(command.target.name);
        if (command.target.window) parts.push(command.target.window);
      }
      break;
    case "click":
    case "click_ref":
      if (command.label) parts.push(command.label);
      break;
    case "type":
      if (command.target?.kind === "name") {
        parts.push(command.target.name);
        if (command.target.window) parts.push(command.target.window);
      }
      break;
    default:
      break;
  }
  return parts.join(" ");
}

/** Stable single-use approval fingerprint bound to exact normalized action + target + frame + generation + scope. */
export function liveApprovalFingerprint(
  command: LiveCommand,
  frameId: number,
  generation: number,
  windowTitle: string,
  element?: LiveElementRef,
  windowHwnd?: string,
  scopeGeneration = 0,
): string {
  const rid = element?.runtimeId?.length ? `:${element.runtimeId.join(".")}` : "";
  const targetKey = element
    ? `ref:${element.id}:${element.type}:${element.name}${rid}`
    : targetTextForInspection(command, undefined);
  const payload = JSON.stringify({
    op: command.op,
    cmd: command,
    frameId,
    generation,
    scopeGeneration,
    windowHwnd: windowHwnd ?? "",
    windowTitle,
    targetKey,
  });
  return payload;
}

/** Deterministic safety decision for one parsed LiveCommand before execution. */
export function decideLiveAction(command: LiveCommand, context: LiveSafetyContext): LiveDecision {
  // 0. Non-mutating communication, planning, refusal, & timing commands.
  if (command.op === "say" || command.op === "plan" || command.op === "done" || command.op === "infeasible" || command.op === "wait") {
    return { kind: "allow" };
  }

  // 1. Dry-run previews everything without executing.
  if (context.mode === "dry-run") {
    return { kind: "deny", reason: "dry-run mode previews commands without executing desktop or overlay actions" };
  }

  // 2. Guide annotations are non-mutating and permitted in guide, background, and drive.
  if (isGuideLiveCommand(command)) {
    if (command.op === "highlight_ref" && !context.resolvedElement) {
      return { kind: "observe", reason: `element @${command.refId} is not present in frame ${context.currentFrameId}` };
    }
    return { kind: "allow" };
  }

  // 3. Guide mode ceiling: strictly forbids any desktop mutation.
  if (context.mode === "guide") {
    return { kind: "deny", reason: `guide mode is visual-only; '${command.op}' cannot mutate the desktop` };
  }

  // 4. Generation and frame freshness check for every desktop-mutating command.
  if (context.generation !== context.currentGeneration) {
    return { kind: "observe", reason: "action generation was revoked by interruption or takeover" };
  }
  if (context.frameId !== context.currentFrameId) {
    return { kind: "observe", reason: `frame ${context.frameId} is stale (current frame is ${context.currentFrameId}); re-observe first` };
  }

  // 5. Mode & trusted ComputerInputPolicy ceiling intersection.
  if (isPhysicalLiveCommand(command)) {
    if (context.mode !== "drive") {
      return {
        kind: "deny",
        reason: `'${command.op}' requires drive mode; active mode is '${context.mode}'`,
      };
    }
    if (context.inputPolicy !== "foreground") {
      return {
        kind: "deny",
        reason: `needs_interaction: '${command.op}' requires trusted computer_use_input_policy=foreground (set in global config or NEKO_COMPUTER_USE_INPUT_POLICY before launch)`,
      };
    }
  }

  // 6. Verify frame-bound @ref existence and enabled state before acting.
  if (
    (command.op === "invoke" || command.op === "setvalue" || command.op === "toggle")
    && command.target.kind === "ref"
  ) {
    if (!context.resolvedElement) {
      return { kind: "observe", reason: `element @${command.target.id} is not present in frame ${context.currentFrameId}` };
    }
    if (!context.resolvedElement.enabled) {
      return { kind: "deny", reason: `element @${command.target.id} ("${context.resolvedElement.name}") is disabled` };
    }
    if (context.inputPolicy === "background" && context.resolvedElement.verb === "needs_interaction") {
      return {
        kind: "deny",
        reason: `needs_interaction: element @${command.target.id} ("${context.resolvedElement.name}") lacks a background UIA pattern`,
      };
    }
  }
  if (command.op === "click_ref" && !context.resolvedElement) {
    return { kind: "observe", reason: `element @${command.refId} is not present in frame ${context.currentFrameId}` };
  }

  // 7. Human takeover boundary: passwords, OTPs, CAPTCHA, credential brokers (never automated!).
  const foldedWindow = foldDiacritics(context.windowTitle);
  const foldedTarget = foldDiacritics(targetTextForInspection(command, context.resolvedElement));
  const combinedContext = `${foldedWindow} ${foldedTarget}`.trim();

  if (
    context.resolvedElement?.isPassword
    || TAKEOVER_SECRET_PATTERN.test(foldedTarget)
    || ((command.op === "type" || command.op === "setvalue") && TAKEOVER_SECRET_PATTERN.test(foldedWindow))
  ) {
    return {
      kind: "takeover",
      reason: "Sensitive credential, password, OTP, or CAPTCHA surface detected; please complete this step manually.",
    };
  }

  // 8. Check if an exact single-use approval already covers this action/frame/generation/scope.
  const fingerprint = liveApprovalFingerprint(
    command,
    context.frameId,
    context.generation,
    context.windowTitle,
    context.resolvedElement,
    context.windowHwnd,
    context.scopeGeneration ?? 0,
  );
  const isAlreadyApproved = context.approvedFingerprint === fingerprint;

  // 9. Always-ask rules (NEVER bypassed by auto or --yolo!).
  if (command.op === "press") {
    const normalized = normalizeChord(command.keys);
    if (CLOSE_WINDOW_CHORDS.has(normalized)) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "close_window", reason: `Closing a tab or window (${normalized}) requires explicit confirmation.` };
    }
    if (DESTRUCTIVE_CHORDS.has(normalized)) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "destructive", reason: `Permanent delete chord (${normalized}) requires explicit confirmation.` };
    }
    if ((normalized === "ENTER" || normalized === "RETURN" || normalized === "CTRL+ENTER") && (
      context.modalActive
      || PAYMENT_PATTERN.test(foldedWindow)
      || AUTH_TRANSITION_PATTERN.test(foldedWindow)
      || OUTBOUND_SEND_PATTERN.test(foldedWindow)
      || DESTRUCTIVE_PATTERN.test(foldedWindow)
    )) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "ambiguous_submit", reason: `Pressing ${normalized} in a sensitive or modal context requires confirmation.` };
    }
  }

  if (isDesktopMutatingLiveCommand(command)) {
    if (CLOSE_BUTTON_PATTERN.test(foldedTarget)) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "close_window", reason: "Closing a window or exiting an application requires confirmation." };
    }
    if (PAYMENT_PATTERN.test(foldedTarget) || (command.op !== "scroll" && PAYMENT_PATTERN.test(foldedWindow) && AMBIGUOUS_SUBMIT_LABEL_PATTERN.test(foldedTarget))) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "payment", reason: "Payment, checkout, or financial action requires explicit confirmation." };
    }
    if (DESTRUCTIVE_PATTERN.test(foldedTarget) || (context.modalActive && DESTRUCTIVE_PATTERN.test(combinedContext) && AMBIGUOUS_SUBMIT_LABEL_PATTERN.test(foldedTarget))) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "destructive", reason: "Destructive or irreversible action requires explicit confirmation." };
    }
    if (OUTBOUND_SEND_PATTERN.test(foldedTarget)) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "outbound_send", reason: "Sending, submitting, or publishing external content requires confirmation." };
    }
    if (AUTH_TRANSITION_PATTERN.test(foldedTarget)) {
      return isAlreadyApproved
        ? { kind: "allow" }
        : { kind: "ask", category: "authentication", reason: "Authentication or permission grant requires explicit confirmation." };
    }
  }

  return { kind: "allow" };
}
