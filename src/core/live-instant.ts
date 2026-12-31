/**
 * Zero-LLM bilingual (Vietnamese + English) instant desktop command grammar (`v2.2.0`).
 *
 * Design invariants:
 * - Compiles directly into typed `LiveCommand` objects (never interpolates raw DSL text).
 * - `miss` hands the request to the planner; `blocked` stops cleanly without silent planner fallback.
 * - Normalizes command keywords only; preserves target control names verbatim.
 * - Exact-name UIA press requires a non-truncated observation and a unique exact match.
 * - `again` / `lại nữa` repeats ONLY an allowlisted navigation command (`scroll`) after fresh observation.
 * - Every emitted command still passes through the exact same `LiveSafetyGate` and mode rules.
 *
 * Pure core domain module (zero adapter or UI imports).
 */
import type { LiveCommand } from "./live-dsl.ts";
import type { LiveElementRef, LiveObservation } from "./live-ports.ts";

export interface RepeatableNavigation {
  readonly command: Extract<LiveCommand, { readonly op: "scroll" }>;
  readonly label: string;
  readonly recordedAt: number;
}

export type InstantResult =
  | { readonly kind: "miss" }
  | { readonly kind: "blocked"; readonly reason: string }
  | {
      readonly kind: "command";
      readonly command: LiveCommand;
      readonly frameId: number;
      readonly repeatable: boolean;
      readonly label: string;
    };

const MAX_INSTANT_CHARS = 120;
const MAX_REPEAT_AGE_MS = 120_000;

function foldKeyword(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function looksLikeCompoundSentence(folded: string): boolean {
  return /\b(?:and then|then|va sau do|roi sau do|sau do)\b/.test(folded)
    || /[;\n\r]/.test(folded);
}

function looksLikeKeyChordToken(raw: string): boolean {
  return /^(?:(?:ctrl|control|alt|shift|win|cmd|meta)\+)+[a-z0-9]+$/i.test(raw.trim());
}

function parseOptionalSmallCount(raw: string | undefined): number | null {
  if (!raw) return 1;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5) return null;
  return parsed;
}

function findExactElements(elements: readonly LiveElementRef[], targetName: string): LiveElementRef[] {
  const want = targetName.trim().toLowerCase();
  if (!want) return [];
  return elements.filter((el) => el.name.trim().toLowerCase() === want);
}

interface InstantShortcut {
  readonly keys: string;
  readonly label: string;
}

const SHORTCUT_MAP = new Map<string, InstantShortcut>([
  ["next tab", { keys: "ctrl+tab", label: "next tab" }],
  ["tab tiep", { keys: "ctrl+tab", label: "tab tiếp" }],
  ["tab tiep theo", { keys: "ctrl+tab", label: "tab tiếp theo" }],
  ["previous tab", { keys: "ctrl+shift+tab", label: "previous tab" }],
  ["prev tab", { keys: "ctrl+shift+tab", label: "previous tab" }],
  ["tab truoc", { keys: "ctrl+shift+tab", label: "tab trước" }],
  ["new tab", { keys: "ctrl+t", label: "new tab" }],
  ["tab moi", { keys: "ctrl+t", label: "tab mới" }],
  ["zoom in", { keys: "ctrl+=", label: "zoom in" }],
  ["phong to", { keys: "ctrl+=", label: "phóng to" }],
  ["zoom out", { keys: "ctrl+-", label: "zoom out" }],
  ["thu nho", { keys: "ctrl+-", label: "thu nhỏ" }],
  ["go back", { keys: "alt+left", label: "go back" }],
  ["quay lai", { keys: "alt+left", label: "quay lại" }],
  ["go forward", { keys: "alt+right", label: "go forward" }],
  ["tien toi", { keys: "alt+right", label: "tiến tới" }],
]);

function extractExactPressTarget(raw: string): string | null {
  const trimmed = raw.trim();
  const patterns = [
    /^(?:press|click|tap)\s+(?:the\s+)?(?:button\s+)?(.+)$/i,
    /^(?:bấm|bam|nhấn|nhan|nhấp|nhap)\s+(?:vào\s+|vao\s+)?(?:nút|nut\s+)?(.+)$/iu,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (!m) continue;
    const candidate = stripWrappingQuotes(m[1]);
    if (!candidate || candidate.length > 60) return null;
    // Never mistake an unquoted key chord (`press ctrl+t`) for a button name.
    const wasQuoted = /^["'].*["']$/.test(m[1].trim());
    if (!wasQuoted && looksLikeKeyChordToken(candidate)) return null;
    return candidate;
  }
  return null;
}

/** Resolve one finalized single-line user utterance into an instant typed `LiveCommand`, `blocked`, or `miss`. */
export function resolveInstant(
  input: string,
  observation: LiveObservation,
  previous?: RepeatableNavigation,
  nowMs: number = Date.now(),
): InstantResult {
  const raw = input.trim();
  if (!raw || raw.length > MAX_INSTANT_CHARS) return { kind: "miss" };
  if (/[\r\n]/.test(raw)) return { kind: "miss" };

  const folded = foldKeyword(raw.replace(/[.!?]+$/g, ""));
  if (!folded || looksLikeCompoundSentence(folded)) return { kind: "miss" };

  // 1. Clear visual guide overlays.
  if (
    folded === "clear guide"
    || folded === "clear overlay"
    || folded === "xoa chi dan"
    || folded === "xoa huong dan"
  ) {
    return {
      kind: "command",
      command: { op: "clear_guide" },
      frameId: observation.frameId,
      repeatable: false,
      label: "clear guide",
    };
  }

  // 2. Repeat allowlisted navigation (`scroll` only; never replays approvals, toggles, or submits).
  if (
    folded === "again"
    || folded === "more"
    || folded === "a little more"
    || folded === "lai nua"
    || folded === "them nua"
    || folded === "them chut nua"
  ) {
    if (!previous || (nowMs - previous.recordedAt) > MAX_REPEAT_AGE_MS) {
      return {
        kind: "blocked",
        reason: "No recent repeatable scroll command is available to repeat.",
      };
    }
    return {
      kind: "command",
      command: previous.command,
      frameId: observation.frameId,
      repeatable: true,
      label: `repeat ${previous.label}`,
    };
  }

  // 3. Directional scroll (`scroll down [1..5]`, `cuộn xuống [1..5]`, etc.).
  const scrollMatch = folded.match(
    /^(?:scroll|cuon)\s+(down|up|left|right|xuong|len|trai|phai)(?:\s+(\d+))?(?:\s+(?:times|lan))?$/,
  );
  if (scrollMatch) {
    const dirRaw = scrollMatch[1];
    const direction: "up" | "down" | "left" | "right" =
      dirRaw === "xuong" || dirRaw === "down" ? "down"
        : dirRaw === "len" || dirRaw === "up" ? "up"
          : dirRaw === "trai" || dirRaw === "left" ? "left"
            : "right";
    const amount = parseOptionalSmallCount(scrollMatch[2]);
    if (amount === null) {
      return { kind: "blocked", reason: "Instant scroll count must be between 1 and 5." };
    }
    return {
      kind: "command",
      command: { op: "scroll", direction, amount },
      frameId: observation.frameId,
      repeatable: true,
      label: `scroll ${direction}${amount > 1 ? ` ${amount}` : ""}`,
    };
  }

  // 4. Safe navigation shortcuts (still gated by LiveSafetyGate: requires drive + foreground policy).
  const shortcut = SHORTCUT_MAP.get(folded);
  if (shortcut) {
    return {
      kind: "command",
      command: { op: "press", keys: shortcut.keys },
      frameId: observation.frameId,
      repeatable: false,
      label: shortcut.label,
    };
  }

  // 5. Exact-name UIA press (`press "Save"`, `bấm Lưu`): strict uniqueness over non-truncated tree.
  const pressTarget = extractExactPressTarget(raw);
  if (pressTarget !== null) {
    if (observation.truncated) {
      return {
        kind: "blocked",
        reason: `Cannot run instant press for "${pressTarget}": UIA element list is truncated so uniqueness cannot be verified.`,
      };
    }
    const matches = findExactElements(observation.elements, pressTarget);
    if (matches.length === 0) {
      return { kind: "miss" };
    }
    if (matches.length > 1) {
      return {
        kind: "blocked",
        reason: `Multiple controls (${matches.length}) match "${pressTarget}" in "${observation.windowTitle || "current window"}"; disambiguation is required.`,
      };
    }
    const targetEl = matches[0];
    if (!targetEl.enabled) {
      return {
        kind: "blocked",
        reason: `Control "${targetEl.name}" is currently disabled.`,
      };
    }
    return {
      kind: "command",
      command: { op: "invoke", target: { kind: "ref", id: targetEl.id } },
      frameId: observation.frameId,
      repeatable: false,
      label: `invoke "${targetEl.name}"`,
    };
  }

  return { kind: "miss" };
}
