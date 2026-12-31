import { bindAutomaticDream, cancelAutomaticDream, scheduleAutomaticDream } from "../adapters/automatic-dream.ts";
import {bindStructuredContext} from "../adapters/context/compactor.ts";
import { promptAnchorMarker } from "./frame-diff.ts";
import { useHistorySearch } from "./history-search.ts";
import { MAX_TRANSCRIPT_QUERY_CHARS } from "./transcript-layout.ts";
import { DisplayHistory } from "../adapters/display-history.ts";
import type { DisplayEntrySeed, DisplayHistoryCursor } from "../core/display-history.ts";
import { createDisplayHistory } from "./display-history.ts";
import { CombinedRows, mapRows, projectRowSources, type RowSource } from "./row-source.ts";
/**
 * `neko chat` — the Ink (React-for-terminal) REPL. The Neko Core UX surface.
 *
 * Clean-room reimplementation of the terminal-coding-agent UX (welcome box, markdown
 * streaming, tool-call lines, inline approval with a diff preview, spinner + elapsed,
 * Esc-to-interrupt, slash commands, history, multiline, Shift+Tab modes). Reuses one Agent
 * for conversation memory. Kept ASCII-safe so it renders on any Windows console codepage.
 */
import { Box, measureElement, render, Static, Text, useApp, useInput, useStdout } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { readFileSync, rmSync } from "node:fs";

import { ApprovalBox, approvalOptions, type Approval, type ApprovalFlash, type PlanExitMode } from "./approval-box.tsx";
import { hitIndexAt } from "./hit-targets.ts";
import { CONTINUE_PROMPT, isInteractiveBrowserRequest, runSlashCommand, SLASH } from "./commands.ts";
import { ctxPercent, fmtAge, fmtDuration, fmtTok, trunc } from "./format.ts";
import { loadPrefs, savePrefs } from "../adapters/prefs.ts";
import { feedbackRuntimeDiagnostics, feedbackSessionLog } from "../adapters/feedback.ts";
import { sendFeedback } from "../adapters/feedback-delivery.ts";
import { clampFps, detectRefreshRate, resolveUiFps } from "../adapters/display.ts";
import { Markdown } from "./markdown.tsx";
import { SelectList, type Overlay } from "./select-list.tsx";
import { TextPrompt } from "./text-prompt.tsx";
import { TranscriptViewer } from "./transcript-viewer.tsx";
import { isEscapeResidue, MAX_INPUT_LINES, TextInput } from "./text-input.tsx";
import { openExternalEditor } from "./external-editor.ts";
import { CompactingLine, DOWN, RunningLine, ThinkingLine, UP, VERBS } from "./thinking-line.tsx";
import { syncOutputDecision, wrapStdoutForSync } from "./sync-stdout.ts";
import { FrameDiffer, HIT_SENTINEL } from "./frame-diff.ts";
import { canFullscreen, emergencyRestore, installAltScreenGuard } from "./altscreen.ts";
import { setApprovalCursorHidden, setFocusReporting, terminalFocusFromInput } from "./terminal-attention.ts";
import { projectLineRows, visibleLineBucket, ScrollRegion, stickyPromptAnchor, useRowScroll, useScroll } from "./scroll.tsx";
import { RichView } from "./rich-transcript.tsx";
import { clearAnsiCache, fallbackRows, getCachedRows, primeAnsiCache, renderNodeRows, rowsCountFor, warmAnsiCache } from "./ansi-cache.ts";
import { DISABLE_MOUSE, isMouseEnabled, parseLastPointer, parseWheelAll, setMouseHover } from "./mouse.ts";
import { brandTitle, saveTitle, setTabTitle, setTerminalTitle, stopTitleDriver } from "./title.ts";
import { copyToClipboard, MAX_COPY_CHARS } from "./clipboard.ts";
import { toolResultDisplayLines, TranscriptLine, type Line, type LineKind } from "./transcript.tsx";

import { Agent, COMPACT_AT, DEFAULT_SYSTEM_PROMPT, estimateRequestTokens, estimateTokens } from "../core/agent.ts";
import { effectiveContextTokens, type Usage } from "../core/cost.ts";
import { loadConfig, type NekoConfig } from "../adapters/config.ts";
import { loadAgent } from "../adapters/agents.ts";
import { ensureNekoHome, rememberNote } from "../adapters/context.ts";
import { disposeClipboardImageReader, readClipboardImage, warmClipboardImageReader, writeClipboardText } from "../adapters/clipboard.ts";
import { describeImage } from "../adapters/vision.ts";
import { clearApiKey, setActiveProfile, setApiKey } from "../adapters/project.ts";
import { clearChatGptCredentials, hasChatGptCredentials, loginChatGpt, openBrowser } from "../adapters/chatgpt-auth.ts";
import { clearGeminiCredentials, discoverGeminiCli, hasGeminiCredentials, loginGemini } from "../adapters/gemini-cli.ts";
import { clearGrokCredentials, hasGrokCredentials, loginGrok } from "../adapters/grok-auth.ts";
import { clearKimiCredentials, hasKimiCredentials, loginKimi } from "../adapters/kimi-auth.ts";
import { clearOpenCodeCredentials, hasOpenCodeCredentials, loginOpenCode } from "../adapters/opencode-auth.ts";
import { clearClineCredentials, hasClineCredentials, loginCline } from "../adapters/cline-auth.ts";
import { installGeminiSupportPack } from "../adapters/gemini-support-pack.ts";
import { compareCodexVersions, discoverCodexSupport } from "../adapters/codex-app-server.ts";
import { installCodexSupportPack } from "../adapters/codex-support-pack.ts";
import { prepareChatGptRequest } from "../adapters/codex-support-repair.ts";
import { discoverOfficeCli, installOfficeSupportPack, type OfficeSupportPackInfo, type OfficeSupportStatus } from "../adapters/office-support-pack.ts";
import { ChatGptVoiceSession, CODEX_VOICE_MIN_VERSION, type ChatGptVoiceControl, type ChatGptVoiceOptions, type VoiceSnapshot } from "../adapters/chatgpt-voice.ts";
import { discoverNativeVoiceAudio } from "../adapters/native-voice-audio.ts";
import { BrowserVoiceSession, type BrowserVoiceOptions } from "../adapters/browser-voice.ts";
import { NekoLiveRuntime } from "../adapters/live-runtime.ts";
import { authChoices, providerChoices } from "../adapters/provider-choice.ts";
import { type RemoteAction, type RemoteHandlers, startRemoteControl, type RemoteControl, type RemoteUiState } from "../adapters/remote-control.ts";
import { loadOrCreatePairing, loadOrCreateSessionPairing, relaySessionCode, revokeRemoteRelay, startRemoteRelay, type RemoteRelay } from "../adapters/remote-relay.ts";
import {
  browserBridgeStage,
  ensureBrowserCapability,
  readBrowserBridgeStatus,
  readBrowserCapability,
  startManagedBrowserBridge,
  type BrowserBridge,
  type BrowserBridgeStage,
} from "../adapters/browser-bridge.ts";
import { browserExtensionSetupMessage, chromeHasMultipleProfiles, openBrowserExtensionSetup } from "../adapters/browser-extension-install.ts";
import { checkForUpdate, selfUpdate } from "../adapters/update.ts";
import { qrMatrix, qrToText } from "../shared/qr.ts";
import { VERSION } from "../shared/version.ts";
import { debug } from "../shared/debug.ts";
import { expandPlaceholders } from "../shared/paste-collapse.ts";
import { prepareCompletionAlert } from "../adapters/completion-sound.ts";
import { buildMcpHub, type McpHub } from "../adapters/mcp.ts";
import { isMode, modeDetail, nextMode, type PermissionMode } from "../core/permissions.ts";
import { getProvider, type Provider } from "../adapters/providers.ts";
import { AsyncSessionWriter, latestSession, loadSession, newSessionId, renameSession, sessionAutoTitle, type Session } from "../adapters/session.ts";
import { createTaskSession, loadTaskSession, taskSessionConfigId, taskSessionContextMode, TaskSwitchCommittedError, type TaskRuntimeInput, type TaskSessionRuntime, type TaskSessionCoordinator } from "../adapters/task-session.ts";
import { applySkillPolicyForTurn, matchesSkill } from "../adapters/skills.ts";
import { ToolRegistry } from "../core/tool-runtime.ts";
import { assertNoConfiguredCredentialInSourceEvents } from "../core/compaction-source.ts";
import { memoryTool } from "../core/memory.ts";
import { wakeRecap } from "../core/living-memory.ts";
import { WEB_EXTRACT_PROMPT } from "../adapters/web.ts";
import { createAdversarialChecker } from "../adapters/adversarial-guard.ts";
import { configureToolRegistry, inheritToolRegistrySettings, restrictToolRegistryForSubagent } from "../adapters/tool-registry.ts";
import { matchedTurnContext, productionTurnContext, subagentTurnContext } from "../adapters/turn-context.ts";
import { planTurnCapabilities } from "../adapters/turn-capabilities.ts";
import {
  contentToText,
  resultSummary,
  isToolFailure,
  buildReplayLines,
  replaySessionLines,
  recoverTodos,
  renderTail,
  clampToRows,
  countNewActivities,
  scrollAwayBaselineOnEdge,
  REPLAY_MAX_LINES,
  RESUME_SUMMARY_AT,
  collapsedToolResultExpandable,
  takeProgressiveCommit,
  streamedAssistantSegment,
  shouldAppendFinalAssistant,
} from "./chat-lines.ts";
import { describeToolCall, toolSchemas } from "../core/tools.ts";
import { createCompletionSupervisor } from "../adapters/completion-supervisor.ts";

import { isText } from "../shared/wire.ts";
import { terminalSafeText } from "../shared/terminal-text.ts";
import { chromeModeChip } from "./chrome-glyphs.ts";

export { ApprovalBox, type Approval }; // re-exported for tests

const PROMPT_ANCHOR_HEIGHT = 1; // mounted only while scrolling; live-tail height stays untouched

const MODE_COLOR = {
  default: "gray",
  "accept-edits": "yellow",
  plan: "blue",
  auto: "red",
};

export interface ChatTaskLifecycle {
  activeSessionId: string | null;
  shutdown: () => Promise<void>;
}

interface ChatProps {
  contextMemory?: boolean;
  profile?: string;
  yolo: boolean;
  resume?: boolean;
  resumedSession?: Session | null; // resolved by runChat (by id or latest)
  sessionId?: string;
  mcpHub?: McpHub;
  provider?: Provider; // injected in tests; production uses getProvider(cfg)
  automaticDreamProvider?: (cfg: NekoConfig) => Provider;
  clearScreen?: () => void; // Ink's synchronized clear (app.clear), threaded from runChat
  frameDiffer?: FrameDiffer; // the stdout-layer differ; ChatApp feeds it the fullscreen scroll band
  preAltDispose?: (() => void) | null; // alt-screen guard installed by runChat BEFORE the first render (startup fullscreen)
  /** TESTS ONLY: explicit mode override. Production resolves from config + canFullscreen; tests pass this
   * instead of mutating NEKO_FULLSCREEN, which is racy under bun's CI test scheduling (shared process.env
   * across file interleavings made inline tests randomly mount fullscreen on GitHub runners). */
  fullscreen?: boolean;
  /** TESTS ONLY: isolate OSC-title observations from other mounted ChatApp instances. */
  titleDriver?: { set: (name: string, busy: boolean) => void; stop: () => void };
  voiceFactory?: (options: ChatGptVoiceOptions) => ChatGptVoiceControl;
  browserVoiceFactory?: (options: BrowserVoiceOptions) => ChatGptVoiceControl;
  openUrl?: (url: string) => void;
  browserHint?: boolean;
  setupBrowser?: () => Promise<string>;
  officeSupportStatus?: () => OfficeSupportStatus;
  installOfficeSupport?: (options: { force?: boolean; notify: (message: string) => void }) => Promise<OfficeSupportPackInfo | void>;
  prepareChatGptSupport?: typeof prepareChatGptRequest;
  /** Tests inject an observer; production uses the prepared native sound and returns false to request BEL fallback. */
  completionAlert?: () => boolean | void;
  /** Mutable bridge holder so the side panel can mirror Neko's transcript and drive turns. */
  bridgeHolder?: {
    current: BrowserBridge | null;
    onPrompt: ((prompt: string) => void) | null;
    onSnapshot: (() => void) | null;
  };
  /** RunChat awaits this shutdown barrier before printing a resumable task-session handoff. */
  taskLifecycle?: ChatTaskLifecycle;
}

interface ChatTaskRuntime extends TaskSessionRuntime {
  display: DisplayHistory;
  agent: Agent;
  registry: ToolRegistry;
}

/** Live-tail pump cadence: deltas accumulate in refs and the screen syncs at most every STREAM_PUMP_MS
 *  (~25fps). Streaming re-parses markdown a few times a second instead of once per token - smooth, no
 *  flicker, far less CPU. A coalesced trailing timer publishes final deltas even when a provider stays busy. */
export const STREAM_PUMP_MS = 40;
/** Scrolled-away cadence: the live tail sits BELOW the viewport, so each pump costs a full React render
 *  plus the streamed-markdown re-render for rows nobody can see. At 25fps that saturated the event loop
 *  and queued wheel input behind it ("scrolling lags while Neko is working", field report 2026-07-28).
 *  Reading mode drops to ~3fps (refs keep accumulating; the relay pushes from the same pump, still live at
 *  300ms); re-pinning to the bottom pumps immediately. */
export const STREAM_PUMP_SCROLLED_MS = 300;
/** Leading-edge pump gate: allow when at least the cadence has elapsed since the last pump. Extracted as a
 *  pure function so the 40ms/300ms contract is verified by a deterministic unit test - a wall-clock
 *  simulation cannot, because under CPU load the OBSERVED pump cadence varies 3-6x (40-433ms measured). */
export const shouldStreamPump = (now: number, lastPump: number, scrolledAway: boolean): boolean =>
  now - lastPump >= (scrolledAway ? STREAM_PUMP_SCROLLED_MS : STREAM_PUMP_MS);

export function ChatApp({ contextMemory, profile, yolo, resume, resumedSession, sessionId, mcpHub, provider, automaticDreamProvider, clearScreen, frameDiffer, preAltDispose, fullscreen: fullscreenOverride, titleDriver, voiceFactory, browserVoiceFactory, openUrl, browserHint, setupBrowser, officeSupportStatus = discoverOfficeCli, installOfficeSupport = installOfficeSupportPack, prepareChatGptSupport = provider ? undefined : prepareChatGptRequest, completionAlert, bridgeHolder, taskLifecycle }: ChatProps) {
  const { exit, suspendTerminal } = useApp();
  const { stdout } = useStdout();
  // Clear the terminal the Ink-SAFE way: Ink 7 uses synchronized output + manages its own ANSI erase
  // sequences, so writing a raw `\x1b[2J\x1b[3J\x1b[H` to stdout mid-frame DESYNCS Ink and freezes the
  // TUI on real terminals (Windows Terminal / PowerShell were dead after /resume). `app.clear()` clears
  // through Ink's own log-update so the frame stays consistent. Falls back to a no-op in tests.
  const clearTerm = () => { try { clearScreen?.(); } catch { /* headless */ } };
  const ringCompletion = () => {
    try { if (completionAlert && completionAlert() !== false) return; }
    catch { /* fall through to BEL */ }
    try { if (stdout?.isTTY) stdout.write("\x07"); }
    catch { /* A terminal notification must never change turn outcome. */ }
  };
  const [cols, setCols] = useState(stdout?.columns ?? 80);
  const [rows, setRows] = useState(stdout?.rows ?? 24);
  const [resizeKey, setResizeKey] = useState(0); // bump to force a clean full redraw on resize
  const [started, setStarted] = useState(Boolean(resumedSession?.messages?.some((message) => message.role !== "system"))); // resumed work is not an empty first-run composer
  const rcRef = useRef<RemoteControl | null>(null);
  const relayRef = useRef<RemoteRelay | null>(null);
  const relayScopeRef = useRef<{ key: string; hub: boolean; url: string } | null>(null);
  const relayHostIdRef = useRef(newSessionId()); // one opaque remote-control slot per running TUI
  const browserRequestBypassRef = useRef<string | null>(null);
  const officeRequestBypassRef = useRef<{ text: string; withoutInstall: boolean } | null>(null);
  // Once the Office pack install has FAILED this session, stop re-offering it on every matching
  // prompt (the download+fail loop the owner hit). Matching prompts then proceed WITHOUT the pack;
  // an explicit /support office install clears this and retries.
  const officeInstallFailedRef = useRef(false);
  const browserSetupTaskRef = useRef<string | undefined>(undefined);
  const browserAttachSeqRef = useRef(0);
  const browserAttachFlowRef = useRef<{ id: number; stage?: BrowserBridgeStage; timer?: ReturnType<typeof setInterval> } | null>(null);
  const remoteSinkRef = useRef<((chunk: string) => void) | null>(null); // streams a turn's output to a remote SSE client
  const remoteActRef = useRef<((line: string) => void) | null>(null); // streams tool-activity lines (the phone's process ticker)
  const remoteLineRef = useRef<((kind: LineKind, text: string) => void) | null>(null); // collects info/error lines for a remote turn
  const voiceRef = useRef<ChatGptVoiceControl | null>(null);
  const liveRef = useRef<NekoLiveRuntime | null>(null);
  const voiceStoppingRef = useRef(false);
  const voiceErrorShownRef = useRef(false);
  const voiceTurnRef = useRef(false);
  const voiceTurnRunnerRef = useRef<(text: string) => Promise<string>>(async () => { throw new Error("voice turn runner is not ready"); });
  const voiceModeRef = useRef("voice");
  const [rcOn, setRcOn] = useState(false);
  const cfg = useRef(loadConfig({ profile })).current;
  if (contextMemory) cfg.data.context_mode = "structured";
  const tabTitle = titleDriver?.set ?? setTabTitle;
  const stopTabTitle = titleDriver?.stop ?? stopTitleDriver;
  // The registry is built below after approval callbacks exist. Use a conservative startup catalog
  // for the pre-mount resume decision; configured/loaded schemas replace it everywhere thereafter.
  const startupToolSchemas = useMemo(() => [...toolSchemas(), ...(mcpHub?.toolSchemas() ?? [])], [mcpHub]);
  const idRef = useRef(0);
  const streamRef = useRef("");
  // Assistant text already moved into <Static> by progressive commit since the last flushStream.
  // Finalize must count this too — streamRef alone is only the live remainder.
  const progressiveAssistRef = useRef("");
  const lastPumpRef = useRef(0);
  const streamPumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false); // mirrors `busy` for closures (onSubmit's queue decision) — no stale read
  const alwaysApproved = useRef<Set<string>>(new Set());
  const historyRef = useRef<string[]>([]);
  const historyPos = useRef(0);
  const multilineRef = useRef("");
  const queueRef = useRef<string[]>([]);
  const drainingQueuedRef = useRef(false);
  const queuedTaskDispatchRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const feedbackRequestRef = useRef<AbortController | null>(null);
  useEffect(() => () => { feedbackRequestRef.current?.abort(); feedbackRequestRef.current = null; }, []);
  const verbRef = useRef(VERBS[0]); // playful "thinking" verb, repicked each turn
  const startRef = useRef(0);
  const resumedRef = useRef<Session | null>(resumedSession ?? (resume ? latestSession(process.cwd()) : null));
  const activeSessionCwdRef = useRef(resumedRef.current?.cwd ?? process.cwd());
  // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
  const initialFullscreen = fullscreenOverride ?? (cfg.fullscreen && canFullscreen((stdout as any) ?? process.stdout));
  const sessionIdRef = useRef(sessionId ?? resumedRef.current?.id ?? newSessionId());
  const createdAtRef = useRef(resumedRef.current?.createdAt ?? new Date().toISOString());

  // A LARGE startup resume (--resume/-c) defers its replay to a mount effect that offers the
  // resume-from-summary prompt (same gate as the /resume picker), rather than inline-replaying a huge
  // thread and dropping you into a near-full window with no choice.
  const startupNeedsChoiceRef = useRef<boolean | null>(null);
  if (startupNeedsChoiceRef.current === null) {
    startupNeedsChoiceRef.current = !!resumedRef.current &&
      estimateRequestTokens(resumedRef.current.messages, startupToolSchemas) > RESUME_SUMMARY_AT * cfg.contextWindow &&
      !loadPrefs().resumeAlwaysFull;
  }
  const [lines, setLines] = useState<Line[]>(() => {
    const out: Line[] = [{ id: idRef.current++, kind: "welcome", text: "" }];
    const wake = wakeRecap(cfg.resolvedHome, activeSessionCwdRef.current, { excludeSessionId: resumedRef.current?.id });
    if (wake) out.push({ id: idRef.current++, kind: "info", text: wake });
    if (resumedRef.current && !startupNeedsChoiceRef.current) {
      // Project the prior conversation back onto the screen. Keep tool calls/results so interrupted
      // work remains visible, but leave the canonical full messages untouched for model continuation.
      out.push(...(initialFullscreen
        ? []
        : replaySessionLines(resumedRef.current.messages, () => idRef.current++, {
            columns: cols,
            maxRows: Math.max(8, Math.min(20, rows - 10)),
          })));
      out.push({ id: idRef.current++, kind: "info", text: `(resumed ${resumedRef.current.id} - ${resumedRef.current.messages.length} messages)` });
      const savedMode = resumedRef.current.mode;
      if (isMode(savedMode) && savedMode !== cfg.mode && !yolo) {
        out.push({ id: idRef.current++, kind: "info", text: `mode restored: ${savedMode} — ${modeDetail(savedMode)} (session; config default is ${cfg.mode})` });
      }
      const left = recoverTodos(resumedRef.current.messages).filter((t) => t.status !== "completed").length;
      if (left) out.push({ id: idRef.current++, kind: "info", text: `Picking up where you left off - ${left} task${left > 1 ? "s" : ""} still open. Just tell me to keep going (in your own words), or /continue.` });
    }
    if (cfg.usesChatGptAuth && !hasChatGptCredentials()) {
      out.push({ id: idRef.current++, kind: "info", text: "ChatGPT is not signed in - type /login to connect Plus/Pro (no API billing)." });
    } else if (cfg.usesGeminiAuth && !hasGeminiCredentials()) {
      out.push({ id: idRef.current++, kind: "info", text: "Google is not configured - type /login for a Gemini API key or Code Assist Enterprise." });
    } else if (cfg.usesKimiAuth && !hasKimiCredentials()) {
      out.push({ id: idRef.current++, kind: "info", text: "Kimi Code is not signed in - type /login to connect your account (no API key)." });
    } else if (cfg.usesGrokAuth && !hasGrokCredentials()) {
      out.push({ id: idRef.current++, kind: "info", text: "Grok is not signed in - type /login to connect your subscription (no XAI_API_KEY billing)." });
    } else if (cfg.usesClineAuth && !hasClineCredentials()) {
      out.push({ id: idRef.current++, kind: "info", text: "Cline Account is not signed in - type /login to connect with device OAuth." });
    } else if (!cfg.apiKey && !cfg.isLocalEndpoint && !cfg.usesChatGptAuth && !cfg.usesGeminiAuth && !cfg.usesKimiAuth && !cfg.usesGrokAuth && !cfg.usesOpenCodeAuth && !cfg.usesClineAuth) {
      out.push({ id: idRef.current++, kind: "info", text: "No API key found - type /login to add one (or set NEKO_API_KEY)." });
    }
    if (browserHint) {
      out.push({
        id: idRef.current++,
        kind: "info",
        text: "Browser control is optional - ask Neko to browse, or type /browser. Guided setup appears only when needed; no Bun or source command is required.",
      });
    }
    return out;
  });
    const [stream, setStream] = useState("");
    const [input, setInput] = useState("");
    // The pointer handler shadows `input` with the keystroke it receives, so the prompt value is
    // also kept in a ref — that is the only way a drag-selection can slice the text it covers.
    const promptRef = useRef("");
    promptRef.current = input;
    // Paste-collapse state owned here (not in TextInput) so BOTH submit and the external editor
    // (Ctrl+G) can expand `[Pasted text #N]` placeholders to their full content. TextInput stages a
    // paste by writing into this map + bumping the counter; submit consumes the map. See
    // shared/paste-collapse.ts for the pure helpers.
    const pastedContentsRef = useRef(new Map<number, string>());
    // Click-to-caret bridge: TextInput registers its handler here; the fullscreen pointer handler
    // calls it with the click's delta from the hardware caret cell (see the press branch).
    const caretClickRef = useRef<((dRow: number, dCol: number) => number) | null>(null);
    // Drag-to-select inside the PROMPT. The transcript selection is anchored to content rows, which
    // the input is not part of, so it needs its own model: a codepoint range in the input value.
    // The anchor keeps the press POINT as well as its index: every later sample measures from there,
    // so the gesture never depends on a repaint having moved the caret first.
    const inputSelAnchor = useRef<{ index: number; x: number; y: number } | null>(null);
    const indexAtRef = useRef<((dRow: number, dCol: number, fromIndex?: number) => number) | null>(null);
    const [inputSel, setInputSel] = useState<{ from: number; to: number } | null>(null);
    // Windows Terminal can emit hundreds of drag samples per second. Ink is capped to the display
    // rate, so rendering every intermediate prompt range only builds a stale React backlog. Keep the
    // newest range and commit at most once per visual frame; release still flushes synchronously.
    const pendingInputSel = useRef<{ from: number; to: number } | null | undefined>(undefined);
    const inputSelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sameInputSel = (a: { from: number; to: number } | null, b: { from: number; to: number } | null) =>
      a === b || Boolean(a && b && a.from === b.from && a.to === b.to);
    const flushInputSelection = (next: { from: number; to: number } | null) => {
      pendingInputSel.current = undefined;
      if (inputSelTimer.current) { clearTimeout(inputSelTimer.current); inputSelTimer.current = null; }
      setInputSel((old) => sameInputSel(old, next) ? old : next);
    };
    const scheduleInputSelection = (next: { from: number; to: number } | null) => {
      pendingInputSel.current = next;
      if (inputSelTimer.current) return;
      inputSelTimer.current = setTimeout(() => {
        inputSelTimer.current = null;
        const latest = pendingInputSel.current;
        pendingInputSel.current = undefined;
        if (latest !== undefined) setInputSel((old) => sameInputSel(old, latest) ? old : latest);
      }, 16);
    };
    useEffect(() => () => { if (inputSelTimer.current) clearTimeout(inputSelTimer.current); }, []);
    const pastedImagesRef = useRef(new Map<number, string>()); // [Image #N] id -> data: URL (shares the paste id counter)
    const nextPasteIdRef = useRef(1);
    // Reset the shared id counter only when NOTHING is staged - a still-staged image (its turn is
    // consuming asynchronously, or it was staged mid-turn) must not have its id reused.
    const commitPastes = () => { pastedContentsRef.current.clear(); if (!pastedImagesRef.current.size) nextPasteIdRef.current = 1; };
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [approvalFlash, setApprovalFlash] = useState<ApprovalFlash | null>(null);
  const [approvalHint, setApprovalHint] = useState<string | null>(null);
  const approvalHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // DEC focus reporting is attention-aware rather than notification-happy: assume the terminal is
  // being watched until it explicitly reports focus-out. Unsupported terminals therefore stay silent.
  const terminalFocusedRef = useRef(true);
  useInput((input) => {
    const focused = terminalFocusFromInput(input);
    if (focused !== null) terminalFocusedRef.current = focused;
  });
  useEffect(() => {
    setFocusReporting(stdout, true);
    return () => setFocusReporting(stdout, false);
  }, [stdout]);
  // Inline mode has no FrameDiffer cursor suffix. Hide the terminal's real caret while approval owns
  // the bottom surface, or it lingers as an orange bar inside the box's last painted border cell.
  useEffect(() => {
    if (!approval) return;
    setApprovalCursorHidden(stdout, true);
    return () => setApprovalCursorHidden(stdout, false);
  }, [approval !== null, stdout]);
  const [approvalHover, setApprovalHover] = useState<number | null>(null);
  const approvalFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const approvalFlashRef = useRef<ApprovalFlash | null>(null);
  // Decision keys only settle when "armed". A non-y/a/n printable disarms briefly so mid-word junk
  // like typing `xyz` cannot fire on the embedded `y` (raise-bar-11 lived). Idle re-arms.
  const approvalArmedRef = useRef(true);
  const approvalArmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tool results that already paint `(interrupted)` — skip the turn-level duplicate banner.
  const interruptedBannerShownRef = useRef(false);
  useEffect(() => {
    setApprovalHover(null);
  }, [approval]);
  const approvalSeqRef = useRef(0);
  const remoteApprovalRef = useRef<{ id: string; approval: Approval } | null>(null);
  const overlaySeqRef = useRef(0);
  const remoteOverlayRef = useRef<{ id: string; overlay: Overlay } | null>(null);
  const relayUiRef = useRef<RemoteUiState>({});
  const [pendingMulti, setPendingMulti] = useState(false);
  // ACP restores session.mode on resume; TUI previously always rebooted to config mode, so a
  // Shift+Tab to plan/default silently vanished under --continue (lived UX-3 trust/clarity).
  const resumedMode = resumedRef.current?.mode;
  const [mode, setMode] = useState<PermissionMode>(
    yolo ? "auto" : (isMode(resumedMode) ? resumedMode : cfg.mode),
  );
  const modeRef = useRef<PermissionMode>(mode);
  useEffect(() => {
    modeRef.current = mode;
    relayRef.current?.refresh();
  }, [mode]);
  const [elapsed, setElapsed] = useState(0);
  const [queued, setQueued] = useState(0);
  const [step, setStep] = useState(0);
  const [reasoning, setReasoning] = useState("");
  const [voiceSnapshot, setVoiceSnapshot] = useState<VoiceSnapshot | null>(null);
  const [voiceTranscript, setVoiceTranscript] = useState<{ role: string; text: string } | null>(null);
  const [voiceControlHover, setVoiceControlHover] = useState<"mute" | "stop" | null>(null);
  const [voiceNow, setVoiceNow] = useState(Date.now());
  const reasoningRef = useRef("");
  const toolStreamRef = useRef("");
  const turnInStartRef = useRef(0);
  const turnOutStartRef = useRef(0);
  const turnCallsStartRef = useRef(0);
  const liveUsageRef = useRef<Usage | null>(null);
  const turnGeneratedCharsRef = useRef(0);
  const usageSnapshotCharsRef = useRef(0);
  const turnInputEstimateRef = useRef(0);
  const turnStartedAtRef = useRef(0);
  const [todos, setTodos] = useState<{ content: string; status: string }[]>(() =>
    resumedRef.current ? recoverTodos(resumedRef.current.messages) : [],
  );
  const [overlay, setOverlayState] = useState<Overlay | null>(null);
  const overlayOpenRef = useRef(false);
  const queuePausedForPickerRef = useRef(false);
  const queuePauseNoticeShownRef = useRef(false);
  const [queueHoldNotice, setQueueHoldNotice] = useState<string | null>(null);
  const resumeTransitionRef = useRef(false);
  const announcePausedQueue = () => {
    if (!resumeTransitionRef.current && !overlayOpenRef.current && queuePausedForPickerRef.current && queueRef.current.length && !queuePauseNoticeShownRef.current) {
      queuePauseNoticeShownRef.current = true;
      setQueueHoldNotice(`${queueRef.current.length} queued input(s) held. Session ${sessionIdRef.current} transcript: ${terminalSafeText(activeSessionCwdRef.current, { maxChars: 180 })}; tool root: ${terminalSafeText(process.cwd(), { maxChars: 180 })}. Use /queue resume to run here, or /queue discard to drop them.`);
    }
  };
  const setOverlay = (next: Overlay | null) => {
    const closed = overlayOpenRef.current && !next;
    // A picker can receive Esc before the awaiting drain loop resumes. Mark the held queue now,
    // while the queued command opens it, so cancellation cannot release the next task on old state.
    if (next && drainingQueuedRef.current && queueRef.current.length) queuePausedForPickerRef.current = true;
    overlayOpenRef.current = !!next;
    setOverlayState(next);
    if (closed && queuePausedForPickerRef.current) queueMicrotask(announcePausedQueue);
  };
  // Fullscreen is fixed at mount; incapable terminals stay inline.
  const [fullscreen] = useState<boolean>(initialFullscreen);
  const fullscreenRef = useRef(fullscreen);
  const contentColsRef = useRef(Math.max(20, (stdout?.columns ?? 80) - 4));
  useEffect(() => { fullscreenRef.current = fullscreen; }, [fullscreen]);
  // Brand the tab title on mount - AFTER Ink's first render, when VT processing is on, so the OSC 2 write
  // reliably lands (a pre-render write can be dropped before the console enables VT). The session's name
  // (resumed name / first message) or "Neko Core"; it stays put - handle() only renames on the FIRST turn.
  // The driver then owns it: a blinking dot while busy, and (on Windows) a keeper re-assert against
  // console-title clobbers (see title.ts) until unmount.
  useEffect(() => {
    tabTitle(titleTaskRef.current || "Neko Core", false);
    return stopTabTitle;
  }, []);
  const [fps, setFps] = useState(() => resolveUiFps(cfg.uiFpsConfig).fps);
  const fpsRef = useRef(fps);
  useEffect(() => { fpsRef.current = fps; }, [fps]);
  useEffect(() => {
    if (resolveUiFps(cfg.uiFpsConfig).mode !== "auto") return;
    void detectRefreshRate().then((hz) => {
      if (!hz) return;
      const next = clampFps(hz);
      if (next !== fpsRef.current) {
        setFps(next);
        addLine("info", `display detected at ${hz}Hz - scrolling now runs at ${next}fps (input echo cap follows from the next launch)`);
      }
    }).catch(() => {});
  }, []);
  const [viewH, setViewH] = useState(Math.max(3, (stdout?.rows ?? 24) - 8)); // stable outer transcript height (anchor + band)
  const transcriptBoxRef = useRef<any>(null); // measure the outer flex region so a conditional anchor cannot resize its own input
  const scrollAwayLenRef = useRef(0); // lines.length when the user scrolled away -> "N new messages" pill count
  const scrollAwayArmedRef = useRef(false); // rising-edge arm so baseline is set before first pill paint
  const estCacheRef = useRef({ len: -1, schemaCount: -1, val: 0 }); // footer ctx% estimate, cached across stream deltas
  // Tab title = the session NAME (stable), not the per-turn prompt. A resumed session keeps its name: its
  // /title name (pinned) or its first user message; a fresh one is named on its first turn (see handle()).
  const titleLockedRef = useRef(!!resumedSession?.title); // a resumed /title name stays pinned
  const titleTaskRef = useRef((() => {
    const name = resumedSession?.title || sessionAutoTitle(resumedSession?.messages ?? []);
    return name ? trunc(name, 40) : "";
  })());
  const pinnedTitleRef = useRef(resumedSession?.title ?? ""); // full persisted /title; tab text stays truncated separately
  const altDisposeRef = useRef<null | (() => void)>(preAltDispose ?? null); // alt-screen teardown (adopts runChat's pre-render guard)
  const [viewer, setViewer] = useState<Line[] | null>(null); // /transcript: full-thread scroll+search viewer
  const feedbackPreviewCloseRef = useRef<(() => void) | null>(null);
  const [search, setSearch] = useState<{ q: string; matches: number[]; idx: number } | null>(null); // fullscreen in-viewport find
  const [compacting, setCompacting] = useState<{ start: number } | null>(null); // shows the compacting progress bar
  const compactionControllerRef = useRef<AbortController | null>(null);
  const compactingRef = useRef(false); // guard: never overlap two compactions
  const compactionMountedRef = useRef(true);
  useEffect(() => {
    compactionMountedRef.current = true;
    return () => { compactionMountedRef.current = false; compactionControllerRef.current?.abort(); };
  }, []);
  const interruptActiveWork = () => {
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    const compact = compactionControllerRef.current;
    const turn = controllerRef.current;
    if (compact) compact.abort();
    if (turn) turn.abort();
    return Boolean(compact || turn);
  };
  const [expandedId, setExpandedId] = useState<number | null>(null); // ctrl+o: which tool_result is peeked in full (toggle)
  // Tool calls in flight: shown LIVE with a blinking dot, then committed to <Static> (solid dot) with
  // their result. A keyed list (not one value) because the agent's concurrent path fires all tool_calls
  // before any tool_result. Ref = source of truth for the event handler; state mirrors it for render.
  const inflightRef = useRef<{ key: string; text: string }[]>([]);
  const [inflight, setInflight] = useState<{ key: string; text: string }[]>([]);
  const syncInflight = () => setInflight([...inflightRef.current]);
  const [awaitingKey, setAwaitingKey] = useState(false); // /login: next submit is the API key
  useEffect(() => {
    const waiting = remoteApprovalRef.current;
    if (overlay && remoteOverlayRef.current?.overlay !== overlay) remoteOverlayRef.current = { id: `o${++overlaySeqRef.current}`, overlay };
    else if (!overlay) remoteOverlayRef.current = null;
    const picker = remoteOverlayRef.current;
    relayUiRef.current = {
      turnStartedAt: busy ? turnStartedAtRef.current || Date.now() : undefined,
      verb: todos.find((todo) => todo.status === "in_progress")?.content ?? verbRef.current,
      step,
      queued,
      inflight: inflight.map((item) => item.text),
      compactingStartedAt: compacting?.start,
      approval: approval && waiting ? {
        id: waiting.id,
        toolName: approval.toolName,
        preview: approval.toolName === "exit_plan_mode"
          ? String(approval.args.plan ?? "").slice(0, 4_000)
          : describeToolCall(approval.toolName, approval.args),
      } : undefined,
      overlay: overlay && picker ? {
        id: picker.id,
        title: overlay.title,
        description: overlay.description,
        items: overlay.items.slice(0, 100).map((item) => ({ id: item.id, label: item.label, detail: item.detail })),
      } : undefined,
    };
    relayRef.current?.refresh();
  }, [approval, busy, compacting, inflight, overlay, queued, step, todos]);

  const displayRef = useRef<DisplayHistory | null>(null);
  const displayReadyRef = useRef<Promise<void>>(Promise.resolve());
  const displaySettledRef = useRef(false);
  const displayOlderRef = useRef<DisplayHistoryCursor | null>(null);
  const displayGeneration = useRef(0);
  const resetHistoryScroll = useRef<(() => void) | null>(null);
  const displayReadBusy = useRef(false);
  const seekHistoryStart = useRef(false);
  const displayFailure = useRef<Error | null>(null);
  const historyId = useRef(-1);
  const [historyLoading, setHistoryLoading] = useState(false);
  const searchActiveRef = useRef(false);
  searchActiveRef.current = search !== null;
  const [findError, setFindError] = useState("");

  // eslint-disable-next-line anti-slop/no-unknown-parameters -- Convert an async I/O rejection into a visible error at the UI boundary.
  const showHistoryError = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    setLines((prev) => [...prev, {id: idRef.current++, kind: "error", text: `History unavailable: ${message}`}]);
  };
  const adoptDisplay = (source: Promise<DisplayHistory>) => {
    const generation = ++displayGeneration.current;
    displaySettledRef.current = false;
    displayReadBusy.current = false;
    seekHistoryStart.current = false;
    displayOlderRef.current = null;
    displayFailure.current = null;
    setHistoryLoading(true);
    const liveAfter = idRef.current;
    const ready = source.then(async (history) => {
      await history.flush();
      const page = await history.page();
      if (generation !== displayGeneration.current) return;
      displayRef.current = history;
      resetHistoryScroll.current?.();
      displayOlderRef.current = page.older;
      const restored: Line[] = page.entries.map((entry) => ({...entry, kind: entry.kind === "tool_result" ? "tool_result_full" : entry.kind, id: historyId.current--}));
      setLines((prev) => [
        ...prev.filter((line) => line.kind === "welcome"),
        ...restored,
        ...prev.filter((line) => line.kind !== "welcome" && (line.id >= liveAfter || line.kind === "info" || line.kind === "error")),
      ]);
      if (!fullscreenRef.current) setResizeKey((value) => value + 1);
    }).catch((error) => {
      if (generation !== displayGeneration.current) return;
      displayFailure.current = error instanceof Error ? error : new Error(String(error));
      showHistoryError(error);
    }).finally(() => { if (generation === displayGeneration.current) { displaySettledRef.current = true; setHistoryLoading(false); void drainQueued(); } });
    displayReadyRef.current = ready;
    return ready;
  };
  const loadOlderDisplay = async (allForSearch = false) => {
    const history = displayRef.current;
    const cursor = displayOlderRef.current;
    if (!history || !cursor || displayReadBusy.current) return;
    const generation = displayGeneration.current;
    displayReadBusy.current = true;
    setHistoryLoading(true);
    try {
      let next: DisplayHistoryCursor | null = cursor;
      const pages: Line[][] = [];
      do {
        const page = await history.page(next);
        if (generation !== displayGeneration.current) return;
        pages.push(page.entries.map((entry) => ({...entry, kind: entry.kind === "tool_result" ? "tool_result_full" : entry.kind, id: historyId.current--})));
        next = page.older;
        // Home seeks the oldest page. Avoid laying out every intermediate viewport along the way;
        // keep input/cancellation live while reading, then publish the accumulated pages once.
        if (next && (seekHistoryStart.current || (allForSearch && searchActiveRef.current))) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      } while (next && (seekHistoryStart.current || (allForSearch && searchActiveRef.current)));
      if (generation !== displayGeneration.current) return;
      displayOlderRef.current = next;
      const older = pages.reverse().flat();
      setLines((prev) => [
        ...prev.filter((line) => line.kind === "welcome"),
        ...older,
        ...prev.filter((line) => line.kind !== "welcome"),
      ]);
    } catch (error) { if (generation === displayGeneration.current) { displayOlderRef.current = null; showHistoryError(error); } }
    finally { if (generation === displayGeneration.current) { displayReadBusy.current = false; setHistoryLoading(false); } }
  };
  useEffect(() => {
    const saved = resumedRef.current;
    void adoptDisplay(createDisplayHistory(cfg.resolvedHome, {sessionId: sessionIdRef.current, root: activeSessionCwdRef.current}, saved?.messages ?? [], saved?.displayHistory, saved?.displayPending));
    return () => { displayGeneration.current++; };
  }, []);

  const addLine = (kind: LineKind, text: string, summary?: string, mirror = true, failed = false) => {
    const line: Line = { id: idRef.current++, kind, text, summary };
    if (failed) line.failed = true;
    if (kind === "user" || kind === "assistant" || kind === "tool_call" || kind === "tool_result"
      || (kind === "info" && /^(?:Compacted - |\(rewound last turn|\(conversation reset\)|\(interrupted\)$)/.test(text))) {
      try { displayRef.current?.append(kind, text, summary, failed); }
      catch (error) { displayFailure.current = error instanceof Error ? error : new Error(String(error)); showHistoryError(error); }
    }
    // A streamed answer is rich Markdown before commit. Prime its final rows now so fullscreen never
    // flashes the cheap raw-markdown fallback while the asynchronous cache warmer catches up.
    if (fullscreenRef.current && (kind === "assistant" || kind === "user")) primeAnsiCache(line, contentColsRef.current, cfg);
    remoteLineRef.current?.(kind, text); // a remote turn collects info/error output (slash commands answer THERE)
    setLines((prev) => [...prev, line]);
    if (mirror) {
      relayRef.current?.publish({ type: "line", line: { ...line, text: text.slice(0, 200_000) } }, { durable: true });
      bridgeHolder?.current?.pushPanel({ type: "line", line: { kind, text: text.slice(0, 200_000) } }); // mirror to the side panel
    }
  };

  // Explicit --yolo must be visible in-session: footer shows "yolo", plus one boot line.
  useEffect(() => {
    if (!yolo) return;
    addLine(
      "info",
      "launched with --yolo: approval prompts off while mode is auto; hard credential/system/catastrophic seatbelts remain. Shift+Tab cycles modes and suspends yolo until you return to auto.",
    );
  }, []);

  // Ordinary auto is freer (Grok Build–style): disclose once so outside-write + computer are not silent authority.
  useEffect(() => {
    if (yolo) return;
    if (mode !== "auto") return;
    addLine(
      "info",
      "mode auto: coding tools, outside writes, and computer run without prompts; destructive bash still asks; seatbelts remain.",
    );
  }, []);

  // A late tick cannot prevent a third-party/native stall, but it leaves a precise breadcrumb after
  // recovery instead of a vague "Neko froze" report. Silent by default; NEKO_DEBUG=ui-stall enables it.
  useEffect(() => {
    const intervalMs = 500;
    let expectedAt = Date.now() + intervalMs;
    const timer = setInterval(() => {
      const now = Date.now();
      const lagMs = Math.max(0, now - expectedAt);
      expectedAt = now + intervalMs;
      if (lagMs >= 1_000) {
        debug("ui-stall", () => `event loop resumed after ${lagMs}ms lag; turn_active=${busyRef.current}`);
      }
    }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }, []);

  // Pairing instructions belong to the local terminal. Mirroring them back into the paired browser
  // wastes the transcript, exposes a redundant capability URL on-screen, and recursively describes
  // the transport instead of the conversation.
  const relaySetupLine = (line: Pick<Line, "kind" | "text">) => line.kind === "info" && (
    /^relay session [A-Z0-9-]+ (?:on\b|-\s*open:)/i.test(line.text)
    || /^open this session:/i.test(line.text)
    || (() => {
      const rows = line.text.trim().split("\n");
      return rows.length > 8 && rows.filter((row) => /^[ █▄▀]+$/.test(row.trim())).length >= rows.length - 1;
    })()
  );

  // Bound the in-memory transcript so a marathon session can't grow `lines` (and the resize re-emit)
  // without limit. <Static> is append-only, so when we trim the front we wipe + remount it (resizeKey)
  // to re-print the kept tail cleanly. Generous cap: only a very long session ever trips it.
  const MAX_LINES = 3000;
  useEffect(() => {
    if (displayRef.current || lines.length <= MAX_LINES) return;
    clearTerm(); // Ink-safe clear (was a raw escape that froze real terminals)
    setLines((prev) => [
      { id: idRef.current++, kind: "info", text: "(... earlier transcript trimmed to keep the session fast ...)" },
      ...prev.slice(prev.length - 2000),
    ]);
    setResizeKey((k) => k + 1);
  }, [lines.length]);

  const scrolledAwayRef = useRef(false);
  const maybePump = (force = false) => {
    // Pump gate is the module-scope shouldStreamPump() (STREAM_PUMP_MS / STREAM_PUMP_SCROLLED_MS), so the
    // 40ms/300ms cadence contract is unit-tested deterministically instead of via a flaky wall-clock sim.
    const now = Date.now();
    const cadence = scrolledAwayRef.current ? STREAM_PUMP_SCROLLED_MS : STREAM_PUMP_MS;
    if (!force && !shouldStreamPump(now, lastPumpRef.current, scrolledAwayRef.current)) {
      // Keep the leading-edge throttle, but guarantee one trailing pump. Without this timer the provider
      // can emit its last few deltas inside the cadence window and then remain busy, leaving the visible
      // live tail permanently behind streamRef until the whole turn finishes.
      if (!streamPumpTimerRef.current) {
        const remaining = Math.max(0, cadence - (now - lastPumpRef.current));
        streamPumpTimerRef.current = setTimeout(() => {
          streamPumpTimerRef.current = null;
          maybePump(true);
        }, remaining);
      }
      return;
    }
    if (streamPumpTimerRef.current) {
      clearTimeout(streamPumpTimerRef.current);
      streamPumpTimerRef.current = null;
    }
    lastPumpRef.current = Date.now();
    // Progressive commit: the terminal auto-follows output, so a live region TALLER than the viewport
    // makes it redraw from the top every frame -- the "streaming keeps jumping to the top" bug. Once the
    // buffered reply outgrows the viewport, move its COMPLETED paragraphs (up to the last blank line) into
    // <Static> -- they scroll into scrollback naturally -- and keep only the current paragraph live.
    const viewport = (stdout?.rows ?? 24) - 8;
    const { commit, rest } = takeProgressiveCommit(streamRef.current, viewport);
    if (commit != null) {
      addLine("assistant", commit);
      progressiveAssistRef.current = streamedAssistantSegment(progressiveAssistRef.current, commit);
      streamRef.current = rest;
    }
    setStream(streamRef.current);
    setReasoning(reasoningRef.current);
    const streamText = streamRef.current.slice(-200_000);
    relayRef.current?.publish({ type: "stream", text: streamText });
    bridgeHolder?.current?.pushPanel({ type: "stream", text: streamText });
  };

  const flushStream = () => {
    if (streamPumpTimerRef.current) {
      clearTimeout(streamPumpTimerRef.current);
      streamPumpTimerRef.current = null;
    }
    if (streamRef.current.trim()) addLine("assistant", streamRef.current.trimEnd());
    streamRef.current = "";
    progressiveAssistRef.current = "";
    setStream("");
    relayRef.current?.publish({ type: "stream", text: "" });
    bridgeHolder?.current?.pushPanel({ type: "stream", text: "" }); // end the panel's live bubble
    reasoningRef.current = "";
    toolStreamRef.current = "";
    setReasoning("");
  };
  useEffect(() => () => {
    if (streamPumpTimerRef.current) clearTimeout(streamPumpTimerRef.current);
  }, []);

  // Serialized so concurrent (parallel sub-agent) tool calls prompt one at a time, not at once.
  const gateChain = useRef<Promise<unknown>>(Promise.resolve());
  const gatePending = useRef(0);
  const gate = (toolName: string, args: any): boolean | Promise<boolean> => {
    if (alwaysApproved.current.has(toolName)) return true;
    gatePending.current += 1;
    const next = gateChain.current.then(() => new Promise<boolean>((resolve) => {
      const request = { toolName, args, resolve, queueRemaining: gatePending.current };
      remoteApprovalRef.current = { id: `a${++approvalSeqRef.current}`, approval: request };
      // Arm this request before it can paint. A passive effect may run after a user types a
      // non-decision key, and must not undo that key's 750ms composing guard.
      approvalArmedRef.current = true;
      if (approvalArmTimer.current) { clearTimeout(approvalArmTimer.current); approvalArmTimer.current = null; }
      // Completion is pleasant feedback even while watched; approval is an attention request, so it
      // sounds only after the terminal has reported that the user switched away.
      if (cfg.completionSound && !terminalFocusedRef.current) ringCompletion();
      setApproval(request);
    })).finally(() => {
      gatePending.current = Math.max(0, gatePending.current - 1);
    });
    gateChain.current = next.catch(() => undefined);
    return next;
  };

  const registryRef = useRef<ToolRegistry | null>(null);
  if (!registryRef.current) {
    const baseRegistry = new ToolRegistry(process.cwd(), yolo ? "auto" : (isMode(resumedRef.current?.mode) ? resumedRef.current.mode : cfg.mode), gate, mcpHub);
    baseRegistry.explicitYolo = yolo;
    registryRef.current = configureToolRegistry(
      baseRegistry,
      cfg,
    );
    if (resumedRef.current) registryRef.current.todos = recoverTodos(resumedRef.current.messages);
    // Sub-agents are depth 1. Generic/custom workers inherit the parent's gated authority;
    // reviewer/explorer are intersected with an explicit read-only capability set.
    registryRef.current.subagent = async (prompt, type, signal) => {
      const parent = registryRef.current!;
      const subagentType = type?.trim().toLowerCase();
      const subReg = restrictToolRegistryForSubagent(inheritToolRegistrySettings(
        new ToolRegistry(process.cwd(), parent.mode, parent.prompt, mcpHub),
        parent,
      ), subagentType);
      const plan = planTurnCapabilities({
        rawUserText: prompt,
        source: "delegated",
        imageCount: 0,
        attachmentCount: 0,
        root: subReg.root,
        home: cfg.resolvedHome,
      });
      const lease = subReg.enterTurn({
        name: plan.profile,
        allowedTools: plan.allowedTools,
        allowBackgroundBash: plan.allowBackgroundBash,
        editTarget: plan.editTarget,
        bashPolicy: plan.bashPolicy,
        reason: plan.reason,
      });
      let childProvider: Provider | undefined;
      let child: Agent | undefined;
      try {
        applySkillPolicyForTurn(subReg, prompt, subReg.root, cfg.resolvedHome);
        const systemPrompt = (subagentType && loadAgent(subagentType)?.body) || DEFAULT_SYSTEM_PROMPT;
        childProvider = provider ?? getProvider(cfg);
        child = new Agent({
          provider: childProvider,
          tools: subReg,
          systemPrompt,
          dynamicContext: () => subagentTurnContext(subReg, cfg.resolvedHome),
          maxSteps: cfg.maxSteps,
          maxContextTokens: cfg.contextWindow,
          verifyBeforeExit: cfg.verifyBeforeExit,
          verifyStateChangesBeforeExit: true,
          adaptiveEffort: cfg.adaptiveEffort,
        });
        child.setTurnSystemContext(matchedTurnContext(prompt, subReg, cfg.resolvedHome).text);
        return await child.runResilient(prompt, { signal });
      } finally {
        lease.close();
        subReg.setSkillPolicyForTurn(undefined);
        try { child?.clearTurnSystemContext(); } catch { /* cleanup must not replace the child result */ }
        if (!provider) {
          try { await childProvider?.dispose?.(); } catch { /* cleanup must not replace the child result */ }
        }
      }
    };
    registryRef.current.summarize = async (instruction, content, schema) => {
      const helperProvider = provider ?? getProvider(cfg);
      try {
        const res = await helperProvider.complete([
          { role: "system", content: WEB_EXTRACT_PROMPT },
          { role: "user", content: `${instruction}\n\n<page>\n${content.slice(0, 60000)}\n</page>` },
        ], undefined, undefined, undefined, schema ? { responseSchema: schema } : undefined);
        return res.content ?? "(no answer)";
      } finally {
        if (!provider) {
          try { await helperProvider.dispose?.(); } catch { /* cleanup must not replace the result */ }
        }
      }
    };
    if (cfg.adversarialCheck) {
      registryRef.current.checkAction = createAdversarialChecker(cfg, provider);
    }
  }

  // Incremental persistence: the finally-block persist() only fires when a turn SETTLES. If the process
  // is killed mid-turn (the user closes the terminal), that turn - the user's prompt AND every tool
  // result Neko produced - was lost. This ref lets onEvent snapshot the session at each clean checkpoint
  // (step boundaries, completed tool results) so a resume shows the interrupted work instead of nothing.
  const persistRef = useRef<() => Promise<void>>(async () => {});
  const sessionWriterRef = useRef<AsyncSessionWriter | null>(null);
  if (!sessionWriterRef.current) sessionWriterRef.current = new AsyncSessionWriter();
  const persistErrorShownRef = useRef(false);
  const queuePersist = () => {
    void persistRef.current().catch((error) => {
      if (persistErrorShownRef.current) return;
      persistErrorShownRef.current = true;
      addLine("error", `session checkpoint failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const agentRef = useRef<Agent | null>(null);
  const createAgentForRegistry = (registry: ToolRegistry): Agent => new Agent({
      provider: provider ?? getProvider(cfg),
      tools: registry,
      maxSteps: cfg.maxSteps,
      maxContextTokens: cfg.contextWindow,
      sourceArchiveCredential: () => cfg.apiKey,
      verifyBeforeExit: cfg.verifyBeforeExit,
      verifyStateChangesBeforeExit: true,
      adaptiveEffort: cfg.adaptiveEffort,
      completionSupervisor: provider ? undefined : createCompletionSupervisor(cfg, registry),
      onCheckpoint: () => persistRef.current(),
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      // Refreshed each turn so a mid-session /model switch or NEKO.md edit is reflected at once.
      dynamicContext: () => productionTurnContext(registry, {
        model: cfg.model,
        provider: cfg.provider,
        home: cfg.resolvedHome,
        includeTodos: true,
      }),
      onDelta: (t, kind) => {
        turnGeneratedCharsRef.current += t.length;
        if (kind === "reasoning") {
          reasoningRef.current += t;
          // Reasoning is transient (display-only, only the last lines shown) — keep a bounded tail so
          // a long trace can't grow the per-frame split cost without limit and stall the event loop.
          if (reasoningRef.current.length > 8000) reasoningRef.current = reasoningRef.current.slice(-6000);
          maybePump();
          return;
        }
        if (kind === "tool") {
          toolStreamRef.current += t; // counted in the live meter (a big write_file generating), not shown
          return;
        }
        streamRef.current += t;
        remoteSinkRef.current?.(t);
        maybePump();
      },
      onEvent: (kind, data) => {
        if (kind === "usage") {
          // SAFETY: usage snapshot emitted by this session's own provider callbacks.
          liveUsageRef.current = data as Usage;
          usageSnapshotCharsRef.current = turnGeneratedCharsRef.current;
        } else if (kind === "usage_estimate") {
          // A new Agent step is pending. Its current context has not been booked yet, so replace the
          // prior step's exact snapshot with the Agent's whole-turn estimate until the provider reports.
          liveUsageRef.current = null;
          turnInputEstimateRef.current = Math.max(
            0,
            Number(data?.prompt_tokens ?? turnInStartRef.current) - turnInStartRef.current,
          );
        } else if (kind === "tool_call") {
          flushStream();
          const k = data.id || data.name || `t${inflightRef.current.length}`;
          const call = describeToolCall(data.name, data.arguments);
          inflightRef.current.push({ key: k, text: call });
          remoteActRef.current?.(call);
          relayRef.current?.publish({ type: "activity", id: k, text: call });
          syncInflight();
        } else if (kind === "tool_result") {
          const k = data.call?.id || data.call?.name;
          const idx = inflightRef.current.findIndex((x) => x.key === k);
          const done = idx >= 0 ? inflightRef.current.splice(idx, 1)[0] : { text: describeToolCall(data.call?.name, data.call?.arguments) };
          syncInflight();
          const obs = contentToText(data.observation);
          if (isToolFailure(obs) && /^\(interrupted\)/i.test(obs.trim())) {
            interruptedBannerShownRef.current = true;
          }
          // todo_write folds via resultSummary (raise-bar-12 density); full checklist under Ctrl+O.
          const summary = resultSummary(data.call?.name, obs.split("\n", 400).join("\n"), data.call?.arguments);
          if (summary) addLine("tool_result", `${done.text}\n${obs}`, summary);
          else {
            // Failures stay expanded: paint the call bullet red so deny/interrupt is not success-green.
            addLine("tool_call", done.text, undefined, true, isToolFailure(obs));
            addLine("tool_result", obs);
          }
          setTodos([...registryRef.current!.todos]);
        } else if (kind === "step") {
          setStep(data);
        } else if (kind === "recovery") {
          flushStream();
          addLine("info", `watchdog: provider stream interrupted (${data.reason}); continuing from checkpoint (${data.attempt}/${data.max})`);
          queuePersist();
        } else if (kind === "completion_contract") {
          flushStream();
          addLine("info", `completion contract: ${data.criteria} criterion${data.criteria === 1 ? "" : "s"} fixed before implementation`);
        } else if (kind === "completion_review") {
          flushStream();
          addLine("info", `independent completion review: ${data.verdict}${data.findings ? ` (${data.findings} finding${data.findings === 1 ? "" : "s"})` : ""}`);
        } else if (kind === "completion_contract_unavailable") {
          flushStream();
          addLine("info", `completion contract unavailable; using bounded self-review (${String(data).slice(0, 240)})`);
        } else if (kind === "compact") {
          flushStream();
          setCompacting({ start: Date.now() });
        } else if (kind === "compact_done") {
          setCompacting(null);
        }
      },
    });
  if (!agentRef.current) {
    agentRef.current = createAgentForRegistry(registryRef.current);
    if (resumedRef.current) {
      agentRef.current.messages = [...resumedRef.current.messages];
      agentRef.current.restoreCompletionContract(resumedRef.current.completionContract);
      agentRef.current.cost.restore(resumedRef.current.usage);
      agentRef.current.refreshSystemPrompt();
    }
  }

  const taskSessionRef = useRef<TaskSessionCoordinator<ChatTaskRuntime> | null>(null);
  const taskTransitionRef = useRef(false);
  if (taskLifecycle) taskLifecycle.shutdown = async () => {
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    const session = taskSessionRef.current;
    if (!session?.recoveryRequired) await persistRef.current();
    if (!session) return;
    await session.close();
    taskSessionRef.current = null;
  };
  const createTaskRuntime = async ({ sessionId, taskId, root, scope, messages, sourceEvents, displayHistory, displayPending, contextMode, contextState }: TaskRuntimeInput): Promise<ChatTaskRuntime> => {
    // A fresh registry and Agent are required on EVERY activation, including A -> B -> A.
    // Bind the runtime-owned scope before constructing the Agent or reading any context.
    const registry = configureToolRegistry(new ToolRegistry(process.cwd(), yolo ? "auto" : cfg.mode, gate, mcpHub), cfg);
    registry.explicitYolo = yolo;
    registry.memoryHome = cfg.resolvedHome;
    registry.bindTaskScope(scope);
    registry.disabled.add("workflow");
    registry.disabled.add("playbook");
    const agent = createAgentForRegistry(registry);
    agent.restoreCompactionSourceEvents(sourceEvents);
    // SAFETY: the task coordinator validates and clones every stored message before calling this factory.
    agent.messages = messages as Agent["messages"];
    const context = contextMode === "structured" ? bindStructuredContext({agent, registry, home: cfg.resolvedHome, scope, messages,
      state: contextState, inputBudget: () => cfg.contextWindow - Math.max(0, cfg.maxTokens),
      countTokens: rows => estimateRequestTokens([...rows], registry.schemas()), credential: () => cfg.apiKey,
      publish: (digest, candidate, state) => {
        const active = taskSessionRef.current;
        if (!active || active.id !== sessionId || active.active.id !== taskId) throw new Error("Task changed before context publication");
        return active.checkpointCompaction(digest, candidate, state);
      }}) : undefined;
    const display = await createDisplayHistory(cfg.resolvedHome, {sessionId, taskId, root}, agent.messages, displayHistory, displayPending);
    return {
      display,
      getDisplayHistory: () => display.captureCheckpoint(agent.messages, !busyRef.current && !compactingRef.current),
      getDisplayPending: () => capturePendingDisplay(),
      agent,
      registry,
      getMessages: () => {agent.assertContextReady(); return agent.messages;},
      contextRecoveryRequired: () => agent.contextRecoveryRequired,
      getStructuredContextState: context ? () => context.snapshot(agent.messages) : undefined,
      getSourceEvents: () => {
        const events = agent.compactionSourceEvents();
        assertNoConfiguredCredentialInSourceEvents(events, cfg.apiKey);
        return events;
      },
      assertQuiescent: async () => {
        if (busyRef.current || compactingRef.current || (drainingQueuedRef.current && !queuedTaskDispatchRef.current)
          || queueRef.current.length || queuePausedForPickerRef.current || overlayOpenRef.current
          || controllerRef.current || gatePending.current || remoteApprovalRef.current
          || inflightRef.current.length || registry.bashRunning() || voiceRef.current || liveRef.current
          || feedbackRequestRef.current) {
          throw new Error("Finish the active turn, approval, voice, picker, and queued input before switching tasks");
        }
        await display.flush();
      },
      close: async () => {
        cancelAutomaticDream(registry);
        await display.flush();
        if (!provider) await agent.currentProvider().dispose?.();
      },
    };
  };

  // Production creates the main provider inside ChatApp. Dispose the final live instance on unmount;
  // Agent.setProvider already disposes every superseded instance. An explicitly injected provider is
  // caller-owned (tests and embedders rely on that seam), so never close it here.
  useEffect(() => () => {
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    const taskSession = taskSessionRef.current;
    if (taskSession) {
      if (!taskLifecycle) void taskSession.close().catch(() => { /* a failed lock remains fail-closed */ });
      return;
    }
    if (provider) return;
    try {
      const disposed = agentRef.current?.currentProvider().dispose?.();
      // SAFETY: the host hook hands back a promise-like; member access is guarded before use.
      if (disposed && (disposed as Promise<void>).catch instanceof Function) {
        // SAFETY: the host hook hands back a promise-like; member access is guarded before use.
        void (disposed as Promise<void>).catch(() => {});
      }
    } catch { /* terminal teardown must not be blocked by provider cleanup */ }
  }, [provider]);

  const capturePendingDisplay = (): DisplayEntrySeed[] => {
    const pending: DisplayEntrySeed[] = [];
    if (streamRef.current) pending.push({kind: "assistant", text: streamRef.current});
    for (const call of inflightRef.current) pending.push({kind: "tool_call", text: `${call.text} (interrupted before a result; outcome unknown)`});
    return pending;
  };
  const persist = async () => {
    await displayReadyRef.current;
    if (displayFailure.current) throw displayFailure.current;
    const history = displayRef.current;
    const task = taskSessionRef.current;
    const id = sessionIdRef.current;
    const agent = agentRef.current!;
    const cwd = activeSessionCwdRef.current;
    const messages = structuredClone(agent.messages);
    const pending = capturePendingDisplay();
    const displayComplete = !busyRef.current && !compactingRef.current;
    await history?.flush();
    const reference = history?.captureCheckpoint(messages, displayComplete);
    if (task) { task.checkpoint(); return; }
    return sessionWriterRef.current!.save({
      id,
      displayHistory: reference,
      displayPending: pending,
      createdAt: createdAtRef.current,
      updatedAt: new Date().toISOString(),
      cwd,
      model: cfg.model,
      provider: cfg.provider,
      profile: cfg.profile ?? null,
      mode: modeRef.current,
      title: pinnedTitleRef.current || undefined,
      messages,
      completionContract: agent.completionContract,
      // ACP already persisted usage; TUI left /cost at 0 after --continue (raise-bar-9 lived).
      usage: agent.cost.snapshot(),
    });
  };
  persistRef.current = persist;

  // Standalone compaction and resumed sessions can collect several queued slash commands. Await
  // each handler before starting the next; a model turn's own finally yields to this drain.
  const drainQueued = async () => {
    if (overlayOpenRef.current) {
      if (queueRef.current.length) queuePausedForPickerRef.current = true;
      return;
    }
    if (!displaySettledRef.current || displayFailure.current || resumeTransitionRef.current || queuePausedForPickerRef.current || drainingQueuedRef.current || busyRef.current || compactingRef.current || taskTransitionRef.current) return;
    drainingQueuedRef.current = true;
    try {
      while (queueRef.current.length && !busyRef.current && !compactingRef.current) {
        const next = queueRef.current.shift()!;
        setQueued(queueRef.current.length);
        // A sole queued task command is dispatched only after the prior turn is quiescent. Keep
        // the FIFO locked while awaiting it; additional queued input still blocks a task switch.
        queuedTaskDispatchRef.current = /^\/task(?:\s|$)/.test(next) && queueRef.current.length === 0;
        try { await handle(next); }
        catch (error) { addLine("error", error instanceof Error ? error.message : String(error)); }
        finally { queuedTaskDispatchRef.current = false; }
        if (overlayOpenRef.current) {
          if (queueRef.current.length) queuePausedForPickerRef.current = true;
          break;
        }
      }
    } finally {
      drainingQueuedRef.current = false;
    }
  };
  const resumePausedQueue = () => {
    if (!queuePausedForPickerRef.current || overlayOpenRef.current) return false;
    queuePausedForPickerRef.current = false;
    queuePauseNoticeShownRef.current = false;
    setQueueHoldNotice(null);
    void drainQueued();
    return true;
  };
  const discardPausedQueue = (reason: string) => {
    if (!queuePausedForPickerRef.current) return false;
    const count = queueRef.current.length;
    queueRef.current.length = 0; // keep the array handed to any in-flight slash-command context
    setQueued(0);
    queuePausedForPickerRef.current = false;
    queuePauseNoticeShownRef.current = false;
    setQueueHoldNotice(null);
    addLine("info", `${count} queued input(s) discarded ${reason}; no queued task was run.`);
    return true;
  };
  const queueActionUnavailable = () => addLine("info", "No picker-held queue is ready; finish the picker before resuming, if one is open.");

  // Standalone compaction also serves /compact and resume-from-summary without setting turn busy state.
  const runCompaction = async (reason: "manual" | "auto" | "resume"): Promise<string> => {
    if (compactingRef.current || !compactionMountedRef.current) return "";
    compactingRef.current = true;
    const controller = new AbortController();
    compactionControllerRef.current = controller;
    const signal = busyRef.current && controllerRef.current
      ? AbortSignal.any([controller.signal, controllerRef.current.signal]) : controller.signal;
    setCompacting({ start: Date.now() });
    try {
      const before = estimateTokens(agentRef.current!.messages);
      const summary = await agentRef.current!.compact({
        signal,
        minHeadTokens: 256,
        minSavingsTokens: 64,
      });
      const freed = Math.max(0, before - estimateTokens(agentRef.current!.messages));
      if (summary) {
        const why = reason === "auto" ? "context was nearly full" : reason === "resume" ? "resumed from a summary" : "on request";
        addLine("info", `Compacted - freed ~${fmtTok(freed)} tokens (${why}).`);
      } else if (reason === "manual") {
        const outcome = agentRef.current!.lastCompactionOutcome;
        addLine("info", outcome === "no_gain"
          ? "Compaction skipped: insufficient token savings; original context retained."
          : outcome === "too_small"
            ? "Compaction skipped: older context is too small to justify a model call."
            : "(nothing old enough to compact yet)");
      }
      return summary;
    } catch (error) {
      if (!signal.aborted || agentRef.current!.contextRecoveryRequired) throw error;
      if (compactionMountedRef.current) addLine("info", "Compaction cancelled; original context retained.");
      return "";
    } finally {
      compactionControllerRef.current = null;
      compactingRef.current = false;
      if (compactionMountedRef.current) setCompacting(null);
      // /compact drains here. Resume drains after replay, so queued input cannot run against a
      // half-restored screen; "auto" runs inside handle(), whose own finally drains.
      if (reason === "manual" && compactionMountedRef.current) void drainQueued();
    }
  };

  // Recover todos before optional compaction so plans in the summarized head survive resume.
  const doResume = async (target: Session, mode: "summary" | "full") => {
    if (resumeTransitionRef.current) return addLine("info", "A session resume is already in progress.");
    resumeTransitionRef.current = true;
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    queuePauseNoticeShownRef.current = false;
    setQueueHoldNotice(null);
    const previousHistory = displayRef.current;
    const previousOlder = displayOlderRef.current;
    const previousFailure = displayFailure.current;
    try {
    await persist();
    await adoptDisplay(target.id === sessionIdRef.current && displayRef.current
      ? Promise.resolve(displayRef.current)
      : createDisplayHistory(cfg.resolvedHome, {sessionId: target.id, root: target.cwd}, target.messages, target.displayHistory, target.displayPending));
    if (displayFailure.current) throw displayFailure.current;
    agentRef.current!.messages = [...target.messages];
    agentRef.current!.restoreCompletionContract(target.completionContract);
    agentRef.current!.cost.restore(target.usage);
    agentRef.current!.refreshSystemPrompt();
    sessionIdRef.current = target.id;
    activeSessionCwdRef.current = target.cwd;
    createdAtRef.current = target.createdAt;
    const tname = target.title || sessionAutoTitle(target.messages);
    titleLockedRef.current = !!target.title;
    pinnedTitleRef.current = target.title ?? "";
    titleTaskRef.current = tname ? trunc(tname, 40) : "";
    tabTitle(titleTaskRef.current || "Neko Core", busyRef.current);
    relayRef.current?.refresh();
    const todos = recoverTodos(target.messages);
    registryRef.current!.todos = todos;
    setTodos(todos);
    setStarted(true);
    // Static is append-only; a raw screen wipe would desynchronize Ink.
    if (mode === "summary") {
      setLines((prev) => [...prev, { id: idRef.current++, kind: "info", text: `-- resuming ${target.id} from a summary (${target.messages.length} messages) --` }]);
      try {
        await runCompaction("resume");
      } catch (error) {
        // A failed summary leaves Agent.messages intact. Resume from the raw checkpoint instead of
        // dropping replay through an unobserved rejection from the picker/startup effect.
        const message = error instanceof Error ? error.message : String(error);
        addLine("error", `Could not summarize resumed session (${message}); replaying full saved history.`);
      }
    } else {
      setLines((prev) => [...prev, { id: idRef.current++, kind: "info", text: `-- resumed ${target.id} (${target.messages.length} messages) --` }]);
    }
    const replay: Line[] = [];
    const left = todos.filter((t) => t.status !== "completed").length;
    if (left) replay.push({ id: idRef.current++, kind: "info", text: `Picking up where you left off - ${left} task${left > 1 ? "s" : ""} still open. Just tell me to keep going (in your own words), or /continue.` });
    setLines((prev) => [...prev, ...replay]);
    relayRef.current?.publish({ type: "snapshot", lines: replay.map((line) => ({ ...line, text: line.text.slice(0, 200_000) })) }, { durable: true, reset: true });
    // Input typed while the summary was pending runs only after the saved history is replayed.
    void drainQueued();
    } catch (error) {
      displayRef.current = previousHistory;
      displayOlderRef.current = previousOlder;
      displayFailure.current = previousFailure;
      addLine("error", `Could not resume session: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      resumeTransitionRef.current = false;
      queueMicrotask(announcePausedQueue);
      void drainQueued();
    }
  };

  const openTranscript = () => {
    const full = buildReplayLines(agentRef.current!.messages, () => idRef.current++);
    if (!full.length) { addLine("info", "(nothing in the conversation yet)"); return; }
    setViewer(full);
  };

  // Copy to the clipboard TWO ways so it works everywhere fullscreen mouse-capture disables native
  // select-to-copy: OSC 52 (the terminal/SSH clipboard - covers Windows Terminal, iTerm, kitty, tmux...),
  // AND a native OS write (clip.exe/pbcopy/xclip - covers legacy Windows conhost, which ignores OSC 52).
  // `/copy` = last response; `/copy all` = the whole conversation.
  const copyBoth = (text: string): boolean => {
    // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
    if (!copyToClipboard(text, (stdout as any) ?? process.stdout)) return false;
    writeClipboardText(text);
    return true;
  };
  const copyTranscript = (arg: string) => {
    if (arg.trim() === "all") {
      const text = lines.filter((l) => l.kind === "user" || l.kind === "assistant" || l.kind === "tool_result").map((l) => l.text).join("\n\n");
      const note = text.length > MAX_COPY_CHARS ? `first ${MAX_COPY_CHARS} of ${text.length} chars (clipped - terminals cap the payload)` : `~${text.length} chars`;
      addLine("info", copyBoth(text) ? `copied the conversation to the clipboard - ${note}` : "(nothing to copy)");
      return;
    }
    const last = [...lines].reverse().find((l) => l.kind === "assistant");
    addLine("info", last && copyBoth(last.text) ? "copied the last response to the clipboard" : "(no response to copy yet)");
  };

  // Fullscreen owns mouse input, so transcript selections use content-row anchors that survive scrolling.
  // Prompt selections use codepoint ranges because the prompt lives outside the transcript band.
  const selAnchor = useRef<{ x: number; row: number } | null>(null);
  const edgeDrag = useRef<{ dir: -1 | 1; x: number; startedAt: number } | null>(null);
  const edgeScrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const edgeScrollTick = useRef<() => void>(() => {});
  const stopSelectionAutoScroll = () => {
    edgeDrag.current = null;
    if (edgeScrollTimer.current) { clearTimeout(edgeScrollTimer.current); edgeScrollTimer.current = null; }
  };
  const selectedText = useRef("");                                 // the current persisted selection's text (for Ctrl+C)
  const [copyNote, setCopyNote] = useState<string | null>(null);   // transient copy confirmation, auto-clears
  const copyNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashCopyNote = (msg: string, ms = 2500) => {
    setCopyNote(msg);
    if (copyNoteTimer.current) clearTimeout(copyNoteTimer.current);
    copyNoteTimer.current = setTimeout(() => setCopyNote(null), ms);
  };
  const flashApprovalHint = (msg: string) => {
    setApprovalHint(msg);
    if (approvalHintTimer.current) clearTimeout(approvalHintTimer.current);
    approvalHintTimer.current = setTimeout(() => setApprovalHint(null), 2000);
  };
  useEffect(() => () => {
    if (copyNoteTimer.current) clearTimeout(copyNoteTimer.current);
    stopSelectionAutoScroll();
  }, []);
  const clearSelection = () => {
    stopSelectionAutoScroll();
    if (selectedText.current || selAnchor.current) { selectedText.current = ""; selAnchor.current = null; frameDiffer?.setSelection(null); }
  };
  const copySelection = () => { if (selectedText.current) { copyBoth(selectedText.current); flashCopyNote(`copied ${selectedText.current.length} chars to clipboard`); } };
  const settleApproval = (kind: ApprovalFlash["kind"], expectedId?: string, planExitMode?: PlanExitMode): boolean => {
    const waiting = remoteApprovalRef.current;
    if (!waiting || (expectedId && waiting.id !== expectedId) || approvalFlashRef.current) return false;
    const current = waiting.approval;
    // Plan-exit: UI keys/zones set planExitMode; remote/ACP allow without a choice keeps
    // accept-edits (pre-CONT-2 behavior) so hosts without the new options stay predictable.
    const exitMode: PlanExitMode | undefined = current.toolName === "exit_plan_mode" && kind !== "no"
      ? (planExitMode ?? "accept-edits")
      : undefined;
    const flash: ApprovalFlash = { kind, tool: current.toolName };
    if (exitMode) flash.planExitMode = exitMode;
    approvalFlashRef.current = flash;
    setApprovalFlash(flash);
    setApprovalHint(null);
    if (approvalHintTimer.current) { clearTimeout(approvalHintTimer.current); approvalHintTimer.current = null; }
    approvalFlashTimer.current = setTimeout(() => {
      approvalFlashTimer.current = null;
      if (kind === "always") alwaysApproved.current.add(current.toolName);
      const ok = kind !== "no";
      if (ok && current.toolName === "exit_plan_mode" && registryRef.current!.mode === "plan") {
        const next = exitMode ?? "accept-edits";
        registryRef.current!.mode = next;
        setMode(next);
      }
      current.resolve(ok);
      if (remoteApprovalRef.current?.id === waiting.id) remoteApprovalRef.current = null;
      setApproval(null);
      approvalFlashRef.current = null;
      setApprovalFlash(null);
      relayRef.current?.refresh();
    // Lived raise-bar-12: 140ms always-flash was effectively invisible; keep yes/no snappy,
    // but hold the session-scoped always confirmation long enough to read.
    }, kind === "always" ? 700 : 180);
    return true;
  };
  // The total band content + the top CONTENT row currently visible (matches FrameDiffer.windowRows).
  // bandViewH is one row shorter only while the sticky prompt owns screen row 1.
  const bandTotal = () => paddedRowsRef.current.length + streamRowsRef.current.length;
  // `rowScroll.dist` is React's last committed snapshot. During direct differ hops React is purposely
  // bypassed, so drag selection must read the live ref or its content row freezes at the old viewport.
  const bandStart = () => Math.max(0, bandTotal() - rowScroll.current() - bandViewH);
  const contentRowAt = (screenY: number) => {
    const total = bandTotal();
    if (total === 0) return 0;
    const bandY = screenY - (promptAnchor ? PROMPT_ANCHOR_HEIGHT : 0);
    return Math.max(0, Math.min(total - 1, bandStart() + Math.max(1, Math.min(bandViewH, bandY)) - 1));
  };
  // Normalize anchor+focus (CONTENT rows) into a reading-order selection {r0,c0 <= r1,c1}.
  const selFrom = (a: { x: number; row: number }, b: { x: number; row: number }) => {
    const [f, l] = a.row < b.row || (a.row === b.row && a.x <= b.x) ? [a, b] : [b, a];
    return { r0: f.row, c0: f.x, r1: l.row, c1: l.x };
  };
  // Extract the selected text from the CONTENT rows (paddedRows - what the band shows, incl. rows scrolled
  // off), so a selection that spans past the fold copies in full. Honor columns on the first/last row.
  const selectionText = (sel: { r0: number; c0: number; r1: number; c1: number }): string => {
    const committed = paddedRowsRef.current;
    const live = streamRowsRef.current;
    const total = committed.length + live.length;
    const out: string[] = [];
    for (let r = sel.r0; r <= sel.r1 && r < total; r++) {
      const row = r < committed.length ? committed.at(r) : live[r - committed.length];
      const plain = (row ?? "").replace(/\x1b\[[0-9;]*m/g, ""); // strip SGR -> real text (gutter incl.)
      const from = r === sel.r0 ? sel.c0 - 1 : 0;
      const to = r === sel.r1 ? sel.c1 : plain.length;
      out.push(plain.slice(Math.max(0, from), to).replace(/\s+$/, ""));
    }
    return out.join("\n").replace(/\n+$/, "");
  };
  // Editing the prompt invalidates any highlight over it: the indices no longer point at the same
  // characters. Typing, history navigation, /clear and a submit all land here.
  useEffect(() => { flushInputSelection(null); }, [input]);

  // New transcript content shifts the band, so a screen-anchored highlight would land on the wrong rows -
  // drop the selection whenever the line count changes (a new turn, a committed reply, etc.).
  useEffect(() => { clearSelection(); }, [lines.length]);

  const applyTitle = (name: string) => {
    if (!name) {
      return addLine("info", titleLockedRef.current
        ? `title: "${titleTaskRef.current}" (pinned - /title <name> to change)`
        : `title: auto (follows the current task) - /title <name> to pin one`);
    }
    renameSession(sessionIdRef.current, name);
    titleLockedRef.current = true;
    pinnedTitleRef.current = name;
    titleTaskRef.current = trunc(name, 40);
    tabTitle(titleTaskRef.current, busyRef.current);
    relayRef.current?.refresh();
    addLine("info", `session + tab named "${trunc(name, 60)}"`);
  };

  const applyFps = (choice: number | "auto") => {
    savePrefs({ uiFps: choice === "auto" ? "auto" : clampFps(choice) });
    const r = resolveUiFps(cfg.uiFpsConfig);
    setFps(r.fps);
    if (r.source === "NEKO_FPS" || r.source === "config ui_fps") {
      return addLine("info", `saved, but ${r.source} overrides it - effective rate stays ${r.fps}fps`);
    }
    addLine("info", choice === "auto"
      ? `fps: auto - ${r.detected ? `display ~${r.detected}Hz -> ${r.fps}fps` : `no display reading yet, using ${r.fps}fps (probing in background)`}`
      : `fps: ${r.fps} - scrolling adapts now; the typing-echo cap follows from the next launch`);
    if (choice === "auto" && !r.detected) void detectRefreshRate().then((hz) => { if (hz) { setFps(clampFps(hz)); addLine("info", `display detected at ${hz}Hz - now ${clampFps(hz)}fps`); } }).catch(() => {});
  };

  const resumeInto = (target: Session) => {
    const est = estimateRequestTokens(target.messages, registryRef.current!.schemas());
    const big = est > RESUME_SUMMARY_AT * cfg.contextWindow;
    if (!big || loadPrefs().resumeAlwaysFull) {
      void doResume(target, "full");
      return;
    }
    setOverlay({
      title: `This session is ${fmtAge(target.createdAt)} old and ~${fmtTok(est)} tokens (~${ctxPercent(est, cfg.contextWindow)}% of the window). Resuming in full uses that much context up front.`,
      items: [
        { id: "summary", label: "Resume from a summary (recommended)", detail: "condense older turns first, keep recent ones" },
        { id: "full", label: "Resume the full session as-is", detail: "load every message verbatim" },
        { id: "never", label: "Always resume full - don't ask again", detail: "skip this prompt from now on" },
      ],
      onSelect: (it) => {
        setOverlay(null);
        if (it.id === "never") { savePrefs({ resumeAlwaysFull: true }); void doResume(target, "full"); }
        else void doResume(target, it.id === "summary" ? "summary" : "full");
      },
    });
  };

  useEffect(() => { busyRef.current = busy; }, [busy]);
  useEffect(() => () => {
    rcRef.current?.stop();
    relayRef.current?.stop();
    if (browserAttachFlowRef.current?.timer) clearInterval(browserAttachFlowRef.current.timer);
    browserAttachFlowRef.current = null;
    const voice = voiceRef.current;
    voiceRef.current = null;
    if (voice) void voice.stop("Neko exited");
    const live = liveRef.current;
    liveRef.current = null;
    if (live) void live.stop();
  }, []);

  useEffect(() => {
    if (voiceSnapshot?.state !== "live" && voiceSnapshot?.state !== "muted") return;
    setVoiceNow(Date.now());
    const timer = setInterval(() => setVoiceNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [voiceSnapshot?.state, voiceSnapshot?.startedAt]);
  useEffect(() => {
    if (!voiceSnapshot || overlay || viewer || approval || search) setVoiceControlHover(null);
  }, [voiceSnapshot, overlay, viewer, approval, search]);
  // Updates are staged in the background and take effect only on the next launch.
  useEffect(() => {
    if (!cfg.autoUpdateCheck) return;
    const controller = new AbortController();
    void checkForUpdate(Date.now(), controller.signal).then(async (v) => {
      if (controller.signal.aborted || !v) return;
      if (cfg.autoUpdate) {
        const result = await selfUpdate(() => {}).catch(() => "failed" as const);
        if (controller.signal.aborted) return;
        if (result === "updated") return addLine("info", `auto-updated to ${v} - takes effect the next time neko starts ("auto_update": false to disable)`);
        if (result === "up-to-date") return;
      }
      addLine("info", `a newer Neko (${v}) is available - run \`neko update\``);
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (startupNeedsChoiceRef.current && resumedRef.current) resumeInto(resumedRef.current);
  }, []);
  useEffect(() => () => frameDiffer?.setBand(null), []);
  useEffect(() => {
    if (cfg.fullscreen && !fullscreen) addLine("info", "(fullscreen off: needs an interactive terminal with room - staying inline)");
  }, []);
  // Mount and unmount alone own this guard; reinstalling it after paint can wipe Ink's live frame.
  useEffect(() => {
    if (fullscreenRef.current && !altDisposeRef.current) {
      // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
      altDisposeRef.current = installAltScreenGuard((stdout as any) ?? process.stdout, { mouse: isMouseEnabled() });
    }
    return () => {
      const dispose = altDisposeRef.current;
      altDisposeRef.current = null;
      // Ink can emit its final frame erases just after React unmount begins. Leave the alternate screen
      // on the next task so those bytes still land in the buffer Ink owns, never on the restored shell.
      if (dispose) setTimeout(dispose, 0);
    };
  }, []);
  // Measure the OUTER transcript region (sticky anchor + scroll band), whose height does not change when
  // the anchor mounts. Measuring the inner band made viewH shrink by one row, which changed the chosen
  // anchor, unmounted it, grew viewH again, and created a maximum-update-depth loop.
  useEffect(() => {
    if (!fullscreen || !transcriptBoxRef.current) return;
    const h = measureElement(transcriptBoxRef.current).height;
    if (h > 0 && h !== viewH) setViewH(h); // absolute line-diff (frame-diff.ts) makes the row-shift ghost-free
  });

  // Re-layout on terminal resize - and after the drag settles, do a FULL repaint. Why the full reset is
  // required (image-verified regression): when the window is ENLARGED, the terminal rewraps the old
  // frame's lines, but Ink only clears on width DECREASE - its cursor bookkeeping desyncs from what's
  // really on screen and every following render paints at the wrong offset -> stacked ghost frames
  // (duplicated input boxes + stray dividers). The incremental renderer makes it stickier still: lines
  // it believes "unchanged" are never rewritten, so the rewrapped ghosts persist forever.
  // Sequence after the 150ms debounce: Ink's own clear() (erases + resets the log-update counters via
  // its safe path), an explicit viewport wipe for the ghosts Ink can't account for (goes through the
  // BSU/ESU wrapper -> atomic), then a <Static> remount so the inline transcript re-emits fresh at the
  // new width. In fullscreen the viewport + chrome simply repaint from state (the ANSI cache re-warms
  // at the new width via its width key).
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!stdout) return;
    const onResize = () => {
      setCols(stdout.columns ?? 80);
      setRows(stdout.rows ?? 24);
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
      resizeTimer.current = setTimeout(() => {
        resizeTimer.current = null;
        if (fullscreenRef.current) {
          // Fullscreen: NO wipe. clearScreen()'s log.sync makes Ink believe its frame is still painted,
          // so after a 2J nothing gets rewritten until the next output-changing keypress - the "black
          // screen until you type" bug (image-verified). The alt screen has no rewrap ghosts to wipe;
          // Recompose the LATEST Ink frame at the new geometry and repaint it in full NOW - the hardware
          // caret is static (no periodic blink to supply a follow-up frame), so without this a resize with
          // no typing would leave the band blank until the next keystroke (fullscreen-sim).
          frameDiffer?.forceFullRepaint();
        } else {
          clearScreen?.();
          // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
          (stdout as any).write?.("\x1b[2J\x1b[H");
          setResizeKey((k) => k + 1);
        }
      }, 150);
    };
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
    };
  }, [stdout]);

  // Elapsed timer while a turn runs.
  useEffect(() => {
    if (!busy) return;
    startRef.current = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startRef.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // Paste an image off the clipboard (Alt+V / /paste). Staged for the next turn; needs a vision model.
    /** Read the clipboard image and stage it behind an inline `[Image #N]` token (Claude-Code style):
     * the token travels IN the sentence, deleting it detaches the image, and the id shares the text
     * paste counter so numbering is uniform. Returns the token to insert, or null. */
    const pasteImage = async (): Promise<string | null> => {
      const path = await readClipboardImage(cfg.imageLongEdge);
      if (!path) { addLine("info", "no image in the clipboard"); return null; }
      try {
        const b64 = readFileSync(path).toString("base64");
        // Last-line size gate: an oversized attachment overflows the context window (HTTP 400) and,
        // worse, keeps re-overflowing from history. Refuse honestly instead of sending a doomed turn.
        if ((b64.length * 3) / 4 > cfg.imageMaxBytes) {
          addLine("error", `image too large to attach (~${Math.round((b64.length * 3) / 4 / 1024)}KB) - crop or capture a smaller region and paste again`);
          return null;
        }
        const mime = path.endsWith(".jpg") ? "image/jpeg" : "image/png";
        const id = nextPasteIdRef.current++;
        pastedImagesRef.current.set(id, `data:${mime};base64,${b64}`);
        return `[Image #${id}]`;
      } catch {
        addLine("info", "could not read the pasted image");
        return null;
      } finally {
        // readClipboardImage creates a temp capture; the data URL above owns the bytes now.
        // Remove the file on success, refusal, and read failure so repeated pastes do not fill TEMP.
        try { rmSync(path, { force: true }); } catch { /* best-effort temp cleanup */ }
      }
    };

    // Ctrl+G: open the prompt in $EDITOR / $VISUAL, sync the saved file back. Disabled while a
    // secret is being typed (awaitingKey: never dump a key to a temp file) and while any overlay /
    // viewer / find bar owns input. Re-entrant guard: a second Ctrl+G while the editor is open is a
    // no-op (the spawn is synchronous; Ink is suspended).
    const editorBusyRef = useRef(false);
    const openEditor = () => {
      if (editorBusyRef.current) return;
      if (awaitingKey || overlay || viewer || search) return;
      editorBusyRef.current = true;
      // Fire-and-forget: useInput can't await. Errors surface as a one-line info message.
      openExternalEditor(input, pastedContentsRef.current, {
        suspend: (cb) => suspendTerminal(cb),
        // Leave the alt-screen + disable mouse. Clear altDisposeRef so the active-guard invariant
        // holds; return whether an alt-screen was actually active (inline mode -> false).
        leaveAltScreen: () => {
          if (!altDisposeRef.current) return false;
          altDisposeRef.current();
          altDisposeRef.current = null;
          return true;
        },
        // Re-enter the alt-screen + re-arm mouse (only called when leave returned true). Install a
        // fresh guard and point altDisposeRef at it so the next Ctrl+G / final unmount tears it down.
        reenterAltScreen: () => {
          // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
          altDisposeRef.current = installAltScreenGuard((stdout as any) ?? process.stdout, { mouse: isMouseEnabled() });
        },
        onDifferReset: () => frameDiffer?.reset(),
      }).then((result) => {
        if (result.error) addLine("info", result.error);
        if (result.content !== null && result.content !== input) setInput(result.content);
      }).catch((err) => {
        addLine("info", `editor failed: ${err instanceof Error ? err.message : String(err)}`);
      }).finally(() => { editorBusyRef.current = false; });
    };

  useEffect(() => () => {
    if (approvalFlashTimer.current) clearTimeout(approvalFlashTimer.current);
    if (approvalHintTimer.current) clearTimeout(approvalHintTimer.current);
    if (approvalArmTimer.current) clearTimeout(approvalArmTimer.current);
    approvalFlashRef.current = null;
  }, []);

  const ctrlC = useRef(false);
  useInput((char, key) => {
    if (key.ctrl && char === "c") {
      if (selectedText.current) { copySelection(); clearSelection(); return; } // select-then-Ctrl+C copies the selection
      if (approvalFlashRef.current || approvalFlash) return; // committed approval is visual-only for ~140ms; do not abort after accepting
      if (busy) {
        const controller = controllerRef.current;
        if (controller && !controller.signal.aborted) {
          controller.abort();
          ctrlC.current = true;
          flashCopyNote("cancelling... press ctrl+c again to exit");
          setTimeout(() => { ctrlC.current = false; }, 2000);
          return;
        }
        if (ctrlC.current) return exit();
        return;
      }
      if (input) { setInput(""); ctrlC.current = false; return; }
      if (ctrlC.current) return exit();
      ctrlC.current = true;
      // Exit hints are ephemeral and never enter the durable transcript.
      flashCopyNote("press ctrl+c again to exit");
      setTimeout(() => { ctrlC.current = false; }, 2000);
      return;
    }
    if (key.ctrl && char === "b") { // move a running bash command to the background
      if (registryRef.current?.detachRunningBash()) addLine("info", "(bash moved to background - /bashes to check)");
      return;
    }
    // Keep approval input subscribed from mount so it cannot miss keys between commit and effects.
    if (approval) {
      if (approvalFlashRef.current || approvalFlash) return;
      // Pointer path: the option row's hit zones come from the LAST PAINTED frame (the differ
      // records each HIT_SENTINEL cell), so hover lights exactly what a click settles - the
      // pill's contract, generalized. Zone order matches approvalOptions(): 0 approves, the
      // last denies, the middle (tool box only) is "always". No differ (inline/tests) -> -1.
      const ptr = parseLastPointer(char);
      if (ptr) {
        const zone = hitIndexAt(ptr.x, ptr.y);
        setApprovalHover(zone >= 0 ? zone : null);
        if (ptr.kind === "press" && ptr.left && zone >= 0) {
          const opts = approvalOptions(approval.toolName, approval.args);
          if (approval.toolName === "exit_plan_mode") {
            // Zones: 0=auto, middle=accept-edits, last=deny (not session-always).
            if (zone === opts.length - 1) settleApproval("no");
            else settleApproval("ok", undefined, zone === 0 ? "auto" : "accept-edits");
          } else {
            settleApproval(zone === 0 ? "ok" : zone === opts.length - 1 ? "no" : "always");
          }
        }
        return;
      }
      const c = char.toLowerCase();
      const planExit = approval.toolName === "exit_plan_mode";
      const hintMsg = planExit
        ? "press [y] auto / [e] accept-edits / [n] keep planning"
        : "press [y]es / [a]lways this session / [n]o";
      const disarmApproval = () => {
        approvalArmedRef.current = false;
        if (approvalArmTimer.current) clearTimeout(approvalArmTimer.current);
        approvalArmTimer.current = setTimeout(() => {
          approvalArmTimer.current = null;
          approvalArmedRef.current = true;
        }, 750);
        flashApprovalHint(hintMsg);
      };
      let kind: ApprovalFlash["kind"] | null = null;
      let planExitMode: PlanExitMode | undefined;
      // Esc always denies, even while disarmed (composing junk must still be escapable).
      if (key.escape) {
        kind = "no";
      } else if (planExit) {
        // Claude-shaped: y→auto, e→accept-edits, n→keep planning. [a] is not session-always here.
        if (c === "y") { kind = "ok"; planExitMode = "auto"; }
        else if (c === "e") { kind = "ok"; planExitMode = "accept-edits"; }
        else if (c === "n") { kind = "no"; }
      } else if (c === "y") {
        kind = "ok";
      } else if (c === "a") {
        kind = "always";
      } else if (c === "n") {
        kind = "no";
      }
      if (kind) {
        if (!key.escape && !approvalArmedRef.current) {
          // Mid-word / burst: ignore y/a/n until idle re-arm (raise-bar-11: `xyz` must not approve).
          disarmApproval();
          return;
        }
        const draftBeforeDecision = promptRef.current;
        settleApproval(kind, undefined, planExitMode);
        // The approval hook is always mounted so it cannot miss a fast key, while the previous TextInput
        // listener is removed in a passive effect. During that tiny overlap the same y/a/n can reach both.
        // Restore the pre-decision draft after all listeners for this input chunk have run: the decision
        // never leaks into the composer and an existing queued draft is preserved verbatim.
        queueMicrotask(() => { if (approvalFlashRef.current) setInput(draftBeforeDecision); });
      } else if (
        char &&
        !key.ctrl &&
        !key.meta &&
        char.length === 1 &&
        char >= " "
      ) {
        // Non-decision keys used to vanish silently — users thought focus was broken. Flash the
        // real keys in-box and disarm so a following mid-word y/a/n cannot settle.
        disarmApproval();
      }
      return;
    }
    if (overlay || viewer || search) return; // let the overlay / viewer / find bar own the rest of the keys (Ctrl+C above still works)
    if (voiceRef.current && key.meta && char.toLowerCase() === "m") {
      const voice = voiceRef.current;
      try { voice.setMuted(!voice.snapshot().muted); }
      catch (error) { addLine("error", error instanceof Error ? error.message : String(error)); }
      return;
    }
    if (voiceRef.current && key.meta && char.toLowerCase() === "x") {
      void stopVoice("shortcut");
      return;
    }
    if (key.meta && char === "c") {
      if (awaitingKey) { flashCopyNote("draft copy disabled while entering a secret"); return; }
      if (!input) { flashCopyNote("nothing to copy"); return; }
      const draft = expandPlaceholders(input, pastedContentsRef.current);
      flashCopyNote(copyBoth(draft) ? `copied draft (${draft.length} chars)` : "draft copy failed");
      return;
    }
    if (key.ctrl && char === "o") { // cycle expandable tool outputs: most recent → older → collapse
      // Match TranscriptLine: summarized rows hint/expand only when obs is more than an empty
      // sentinel; plain results still collapse at >8 lines.
      const expandables = lines.filter(
        (l) => l.kind === "tool_result" && (l.summary ? collapsedToolResultExpandable(l.text) : l.text.split("\n").length > 8),
      );
      if (!expandables.length) { addLine("info", "nothing to expand"); return; }
      // Chronological order; walk newest → older, then collapse (raise-bar-12: Ctrl+O was most-recent-only
      // while older rows still advertised "(ctrl+o to expand)").
      setExpandedId((cur) => {
        if (cur == null) return expandables[expandables.length - 1].id;
        const idx = expandables.findIndex((l) => l.id === cur);
        if (idx < 0) return expandables[expandables.length - 1].id;
        if (idx === 0) return null; // oldest already open → collapse
        return expandables[idx - 1].id;
      });
      return;
    }
      // Alt+V is handled INSIDE TextInput (onPasteImage) so the [Image #N] token lands at the caret.
      if (key.ctrl && char === "g") { openEditor(); return; }
      if (key.ctrl && char === "u") return setInput("");
      if (key.ctrl && char === "l") return setLines([{ id: idRef.current++, kind: "info", text: "(cleared)" }]);
      if (key.escape && !busy && !compactingRef.current && input) return setInput("");
    });

  // Esc interrupts a running turn - but NOT while the find bar or /transcript viewer owns Esc (their
  // Esc means "close me"; both hooks fire on the same keypress, so without this gate closing the find
  // bar mid-turn would also abort the model). Close first, then Esc again to interrupt.
  useInput(
    (_char, key) => {
      if (key.escape) interruptActiveWork();
    },
    { isActive: (busy || compacting !== null) && approval === null && search === null && viewer === null },
  );

  // Slash-command menu: navigable suggestions. Up/Down highlight, Tab completes — so the arrows
  // drive the menu instead of falling through to history and rewinding the half-typed command.
  const SLASH_CAP = Math.max(1, Math.min(10, rows - 8));
  const slashOpen = input.startsWith("/") && !busy && approval === null && overlay === null;
  const slashMatches = slashOpen ? SLASH.filter((c) => c.name.startsWith(input.split(/\s+/)[0])) : [];
  const [slashSel, setSlashSel] = useState(0);
  useEffect(() => { setSlashSel((i) => Math.min(i, SLASH_CAP - 1)); }, [SLASH_CAP]);
  useEffect(() => { setSlashSel(0); }, [slashOpen ? input.split(/\s+/)[0] : ""]); // reset highlight when the command token changes

  // History (Up/Down) + Shift+Tab mode cycling, while the input box shows.
  useInput(
    (_char, key) => {
      if (key.tab && key.shift) {
        if (registryRef.current?.taskScope) {
          flashCopyNote("Task mode fixes permission mode for this session; start a new task session to change it.", 1800);
          return;
        }
        const nm = nextMode(registryRef.current!.mode);
        registryRef.current!.mode = nm;
        setMode(nm);
        // Lived CONT-1: durable transcript `mode:` lines were scroll noise; keep the contract flash
        // on the reserved ephemeral status row (same band as copy confirmations). Footer chip still
        // updates immediately. Shift+Tab remains inactive while an ApprovalBox is open (policy C).
        const yoloTag = yolo && nm === "auto" ? "yolo (explicit --yolo; prompts off) — " : "";
        flashCopyNote(`mode: ${yoloTag}${nm} — ${modeDetail(nm)}`, 1800);
        return;
      }
      if (key.ctrl || key.meta) return; // Ctrl+Up/Down scrolls the transcript; never recall prompt history too
      // Slash menu open: arrows highlight a suggestion, Tab completes it — keep history out of it.
      if (slashOpen && slashMatches.length) {
        const cap = Math.min(slashMatches.length, SLASH_CAP);
        if (key.upArrow) { setSlashSel((i) => (i - 1 + cap) % cap); return; }
        if (key.downArrow) { setSlashSel((i) => (i + 1) % cap); return; }
        if (key.tab) {
          const chosen = slashMatches[Math.min(slashSel, cap - 1)];
          if (chosen) setInput(chosen.name + " ");
          return;
        }
      }
      // Ordinary Up/Down belongs to TextInput. It invokes history only at the first/last visual row.
    },
    // Not while a find bar or the /transcript viewer owns Up/Down (their nav would double with history).
    { isActive: !busy && approval === null && overlay === null && viewer === null && search === null },
  );

  const voiceFallback = () => process.platform === "win32"
    ? "Fallback: /voice > Neko Conversational Voice (browser speech, no ChatGPT voice quota), or press Win+H for Windows voice typing (separate from Neko; the OS data policy applies). API Realtime is never selected automatically."
    : "Fallback: /voice > Neko Conversational Voice (browser speech, no ChatGPT voice quota), or your operating system's dictation service. API Realtime is never selected automatically.";

  const stopVoice = async (reason = "user", announce = true) => {
    const voice = voiceRef.current;
    if (!voice) {
      if (announce) addLine("info", "voice is not running");
      return;
    }
    voiceStoppingRef.current = true;
    voiceRef.current = null;
    try { await voice.stop(reason); }
    finally {
      voiceStoppingRef.current = false;
      setVoiceSnapshot(null);
      setVoiceTranscript(null);
      if (announce) addLine("info", `${voiceModeRef.current} stopped; microphone released.`);
    }
  };

  const beginBrowserVoice = async () => {
    if (voiceRef.current) return addLine("info", "voice is already active - use /voice status, /voice mute, or /voice stop");
    voiceModeRef.current = "Neko conversational voice";
    setVoiceTranscript(null);
    const makeVoice = browserVoiceFactory ?? ((options: BrowserVoiceOptions) => new BrowserVoiceSession(options));
    let voice!: ChatGptVoiceControl;
    voice = makeVoice({
      onUtterance: (text) => voiceTurnRunnerRef.current(text),
      onInterrupt: interruptActiveWork,
      openUrl,
      onEvent: (event) => {
        if (event.type === "state") {
          setVoiceSnapshot(event.snapshot);
          if (event.snapshot.state === "stopped" && !voiceStoppingRef.current && voiceRef.current === voice) {
            voiceRef.current = null;
            setVoiceSnapshot(null);
            setVoiceTranscript(null);
            addLine("info", "Conversational voice stopped from the browser; microphone released.");
          }
          return;
        }
        if (event.type === "transcript-delta") {
          setVoiceTranscript({ role: event.role, text: event.delta });
          return;
        }
        setVoiceTranscript(null);
      },
    });
    voiceRef.current = voice;
    setVoiceSnapshot({ state: "starting", muted: false });
    try {
      await voice.start();
      addLine("info", "Neko Conversational Voice opened. Microphone is OFF until you press Start. Browser speech services may process audio online; Neko receives transcript text only and never selects paid Realtime API automatically.");
    } catch (error) {
      if (voiceRef.current === voice) voiceRef.current = null;
      voiceStoppingRef.current = true;
      try { await voice.stop("startup failed"); } catch {}
      voiceStoppingRef.current = false;
      setVoiceSnapshot(null);
      setVoiceTranscript(null);
      addLine("error", `Conversational voice failed: ${error instanceof Error ? error.message : error}`);
    }
  };

  const beginVoice = async (transport: "native" | "browser" = "browser") => {
    if (voiceRef.current) return addLine("info", "voice is already active - use /voice status, /voice mute, or /voice stop");
    if (!hasChatGptCredentials()) {
      addLine("error", "ChatGPT is not signed in. Run /login > OpenAI > ChatGPT Plus/Pro before using subscription voice.");
      return;
    }
    const support = discoverCodexSupport();
    const supportVersion = support.executable?.version;
    const voiceReady = support.state === "ready" && supportVersion
      ? compareCodexVersions(supportVersion, CODEX_VOICE_MIN_VERSION) >= 0
      : false;
    if (!voiceReady) {
      setOverlay({
        title: `GPT-Live needs Codex Support Pack >= ${CODEX_VOICE_MIN_VERSION}.`,
        items: [
          { id: "install", label: "Install and continue", detail: "official OpenAI package; approximately 110 MiB download / 315 MiB disk" },
          { id: "dictation", label: "Use OS Dictation", detail: process.platform === "win32" ? "press Win+H; no Neko download and no live voice reply" : "use the operating system dictation shortcut" },
          { id: "cancel", label: "Not now", detail: "download nothing" },
        ],
        onSelect: (choice) => {
          setOverlay(null);
          if (choice.id === "dictation") return addLine("info", voiceFallback());
          if (choice.id !== "install") return addLine("info", "Voice setup cancelled; microphone stayed off.");
          setBusy(true);
          void installCodexSupportPack({
            minimumVersion: CODEX_VOICE_MIN_VERSION,
            notify: (message) => addLine("info", message),
          })
            .then(async () => {
              addLine("info", transport === "native"
                ? "Codex Support Pack is ready. Starting terminal audio..."
                : "Codex Support Pack is ready. Opening the voice consent page...");
              await beginVoice(transport);
            })
            .catch((error) => addLine("error", `Voice Support Pack failed: ${error instanceof Error ? error.message : error}`))
            .finally(() => setBusy(false));
        },
      });
      return;
    }

    voiceModeRef.current = "GPT-Live via Codex Realtime V3";
    voiceErrorShownRef.current = false;
    setVoiceTranscript(null);
    // A GPT-5.6 text provider may already own an idle App Server. Recreate it lazily after voice so
    // the experimental call never doubles the optional sidecar's steady-state memory.
    if (cfg.usesChatGptAuth && !provider) agentRef.current!.setProvider(getProvider(cfg));
    const makeVoice = voiceFactory ?? ((options: ChatGptVoiceOptions) => new ChatGptVoiceSession(options));
    let voice!: ChatGptVoiceControl;
    voice = makeVoice({
      model: /^gpt-/i.test(cfg.model) ? cfg.model : "gpt-5.5",
      transport,
      tools: agentRef.current!.externalToolSchemas(),
      history: agentRef.current!.providerHistory(),
      executeTool: (call) => agentRef.current!.executeExternalTool(call),
      onEvent: (event) => {
        if (event.type === "state") {
          setVoiceSnapshot(event.snapshot);
          if (event.snapshot.state === "error" && event.snapshot.error && !voiceErrorShownRef.current) {
            voiceErrorShownRef.current = true;
            addLine("error", `${event.snapshot.error}\n${voiceFallback()}`);
          }
          if (event.snapshot.state === "stopped" && !voiceStoppingRef.current && voiceRef.current === voice) {
            voiceRef.current = null;
            setVoiceSnapshot(null);
            setVoiceTranscript(null);
            addLine("info", voiceErrorShownRef.current ? "Voice session closed; microphone released." : "Voice stopped; microphone released.");
          }
          return;
        }
        if (event.type === "transcript-delta") {
          setVoiceTranscript((current) => current?.role === event.role
            ? { role: event.role, text: current.text + event.delta }
            : { role: event.role, text: event.delta });
          return;
        }
        const text = event.text.trim();
        setVoiceTranscript(null);
        if (text) {
          const role = event.role === "user" ? "user" : "assistant";
          // The scrollback marks SPOKEN turns so a later reader can tell them from typed ones;
          // the session messages stay clean text (the marker is UI, not model context).
          addLine(role, `(voice) ${text}`);
          // Voice owns a separate App Server thread while it is live. Mirror finalized transcripts
          // into Neko's session so a later text turn or resumed session keeps the conversation.
          agentRef.current!.messages.push({ role, content: text, ...(role === "user" ? { _neko_internal: false } : undefined) });
          queuePersist();
        }
      },
    });
    voiceRef.current = voice;
    setVoiceSnapshot({ state: "starting", muted: false });
    try {
      const started = await voice.start();
      addLine("info", started.transport === "native"
        ? "GPT-Live is running inside Neko. Microphone is ON; speak naturally, interrupt at any time, or use /voice mute and /voice stop."
        : "Voice compatibility page opened. Microphone is OFF until you press Start voice. Close the tab or use /voice stop to end it.");
    } catch (error) {
      if (voiceRef.current === voice) voiceRef.current = null;
      voiceStoppingRef.current = true;
      try { await voice.stop("startup failed"); } catch {}
      voiceStoppingRef.current = false;
      setVoiceSnapshot(null);
      setVoiceTranscript(null);
      if (!voiceErrorShownRef.current) addLine("error", `${error instanceof Error ? error.message : error}\n${voiceFallback()}`);
    }
  };

  const openVoicePicker = () => {
    const active = voiceRef.current;
    if (!active) {
      const nativeAudio = discoverNativeVoiceAudio();
      setOverlay({
        title: "Voice - choose a mode",
        items: [
          ...(nativeAudio.state === "ready" ? [{
            id: "chatgpt-native",
            label: "Start GPT-Live in terminal",
            detail: `microphone turns on after Enter; duplex V3 + Neko tools; ${nativeAudio.inputDevices.length} input(s)`,
          }] : []),
          { id: "browser", label: "Neko Conversational Voice", detail: "works now in Chrome/Edge; backchannels + interruption; browser data policy applies" },
          { id: "official", label: "Open ChatGPT", detail: "Voice appears only when available to your account/browser; runs outside Neko" },
          {
            id: "chatgpt-browser",
            label: "GPT-Live browser compatibility",
            detail: nativeAudio.state === "ready"
              ? "same ChatGPT V3/tool harness; browser owns WebRTC and microphone consent"
              : `same ChatGPT V3/tool harness; ${nativeAudio.detail}`,
          },
          { id: "dictation", label: "OS Dictation", detail: process.platform === "win32" ? "press Win+H; speech-to-text only, OS data policy applies" : "use the operating system dictation shortcut" },
          { id: "cancel", label: "Cancel", detail: "microphone stays off" },
        ],
        onSelect: (choice) => {
          setOverlay(null);
          if (choice.id === "chatgpt-native") {
            if (nativeAudio.state === "ready") void beginVoice("native");
            else addLine("error", `${nativeAudio.detail}. Choose GPT-Live browser compatibility instead.`);
          } else if (choice.id === "chatgpt-browser") void beginVoice("browser");
          else if (choice.id === "browser") void beginBrowserVoice();
          else if (choice.id === "official") {
            try {
              (openUrl ?? openBrowser)("https://chatgpt.com/");
              addLine("info", "Opened official ChatGPT Voice. Press the Voice button there; GPT-Live runs separately from Neko and Neko does not access that tab, microphone, or session.");
            } catch (error) {
              addLine("error", `Could not open ChatGPT: ${error instanceof Error ? error.message : error}. Open https://chatgpt.com/ manually.`);
            }
          } else if (choice.id === "dictation") addLine("info", voiceFallback());
        },
      });
      return;
    }
    const muted = active.snapshot().muted;
    setOverlay({
      title: `${voiceModeRef.current} - ${active.snapshot().state}`,
      items: [
        { id: "mute", label: muted ? "Unmute microphone" : "Mute microphone", detail: "the realtime session remains connected" },
        { id: "status", label: "Show status", detail: "duration and quota visibility" },
        { id: "stop", label: "Stop voice", detail: "release microphone and close the realtime session" },
        { id: "cancel", label: "Back", detail: "keep voice running" },
      ],
      onSelect: (choice) => {
        setOverlay(null);
        if (choice.id === "mute") {
          try { active.setMuted(!muted); } catch (error) { addLine("error", error instanceof Error ? error.message : String(error)); }
        } else if (choice.id === "status") {
          const snap = active.snapshot();
          const seconds = snap.startedAt ? Math.floor((Date.now() - snap.startedAt) / 1000) : 0;
          addLine("info", `voice: ${snap.state} - ${Math.floor(seconds / 60)}m ${seconds % 60}s\nremaining voice quota is not exposed; Neko never falls back to API billing`);
        } else if (choice.id === "stop") void stopVoice();
      },
    });
  };

  const runBrowserRequest = (text: string) => {
    browserRequestBypassRef.current = text;
    setInput("");
    void handle(text).catch((error) => addLine("error", error instanceof Error ? error.message : String(error)));
  };

  const stopBrowserAttachFlow = (id?: number): boolean => {
    const flow = browserAttachFlowRef.current;
    if (!flow || (id !== undefined && flow.id !== id)) return false;
    if (flow.timer) clearInterval(flow.timer);
    browserAttachFlowRef.current = null;
    return true;
  };

  const offerBrowserAttach = (text: string) => {
    stopBrowserAttachFlow();
    setInput(text);
    const id = ++browserAttachSeqRef.current;
    browserAttachFlowRef.current = { id };

    const finish = () => {
      if (!stopBrowserAttachFlow(id)) return;
      setOverlay(null);
      if (text) {
        addLine("info", "Browser connected - continuing your saved request.");
        runBrowserRequest(text);
      } else {
        addLine("info", "Browser ready - one Chrome tab is attached. Neko will use only that tab when you ask.");
      }
    };
    const pause = () => {
      if (!stopBrowserAttachFlow(id)) return;
      setInput(text);
      addLine("info", text
        ? "Browser setup paused. Your request is still in the input; submit it whenever you are ready."
        : "Browser setup paused. Type /browser whenever you want to continue.");
    };
    const showStage = (stage: BrowserBridgeStage) => {
      const connected = stage === "extension_connected";
      setOverlay({
        title: connected ? "Connect Neko Browser - step 2 of 2" : "Connect Neko Browser - step 1 of 2",
        description: connected
          ? `Extension detected. Just open a NORMAL website tab (any http/https page) - Neko attaches it automatically and continues, no click needed.${text ? " Your request is saved." : ""}`
          : `Finish the install above, then open a NORMAL website tab (http/https, NOT chrome://) - Neko attaches it automatically and continues. Installing alone connects nothing; opening a real tab is what does it.${text ? " Your request is saved." : ""}`,
        search: false,
        showCount: false,
        // Enter defaults to passive waiting while background attachment continues.
        items: [
          { id: "wait", label: "Keep waiting - Neko attaches automatically", detail: connected ? "close this guide; it re-appears when the tab attaches" : "close this guide; Neko keeps detecting the extension in the background" },
          { id: "setup", label: "Open Chrome setup again", detail: "reopen the install surface and exact instructions" },
          text
            ? { id: "without", label: "Continue without browser control", detail: "use web search/fetch or other available tools" }
            : { id: "later", label: "Finish later", detail: "stop detecting; /browser resumes it at any time" },
        ],
        onCancel: pause,
        onSelect: (choice) => {
          if (choice.id === "wait") {
            setOverlay(null);
            return;
          }
          if (choice.id === "setup") {
            if (!stopBrowserAttachFlow(id)) return;
            setOverlay(null);
            setInput("");
            browserSetupTaskRef.current = text;
            void handle("/browser setup").catch((error) => {
              browserSetupTaskRef.current = undefined;
              setInput(text);
              addLine("error", error instanceof Error ? error.message : String(error));
            });
            return;
          }
          if (!stopBrowserAttachFlow(id)) return;
          setOverlay(null);
          if (choice.id === "without" && text) runBrowserRequest(text);
          else addLine("info", "Browser setup paused. Type /browser whenever you want to continue.");
        },
      });
    };
    const check = () => {
      const flow = browserAttachFlowRef.current;
      if (!flow || flow.id !== id) return;
      const stage = browserBridgeStage();
      if (stage === "tab_attached") return finish();
      if (flow.stage === stage) return;
      flow.stage = stage;
      showStage(stage);
    };

    check();
    const flow = browserAttachFlowRef.current;
    if (flow?.id === id) flow.timer = setInterval(check, 500);
  };

  const offerBrowserSetup = (text: string) => {
    const stage = browserBridgeStage();
    if (stage === "extension_connected") return offerBrowserAttach(text);
    if (stage === "tab_attached") return runBrowserRequest(text);
    stopBrowserAttachFlow();
    setInput(text);
    // Lead-in BEFORE the modal so it doesn't appear out of nowhere (owner feedback: overlays pop
    // abruptly). One conversational line frames what the choice is about.
    addLine("info", "Sure - to do that I drive ONE Chrome tab you pick (nothing else). Chrome needs a quick one-time extension setup first; it won't let me install it for you. Your options:");
    setOverlay({
      title: "Use your signed-in Chrome tab for this task?",
      description: "You choose the one tab Neko may control. Other tabs, cookies, passwords, and the cloud relay stay outside this connection.",
      search: false,
      showCount: false,
      items: [
        { id: "setup", label: "Connect Chrome", detail: "recommended - one-time setup, then Neko resumes this request automatically" },
        { id: "without", label: "Continue without browser control", detail: "use web search/fetch or other available tools" },
      ],
      onCancel: () => {
        setInput(text);
        addLine("info", "Browser setup cancelled. Your request is still in the input.");
      },
      onSelect: (choice) => {
        setOverlay(null);
        if (choice.id === "without") return runBrowserRequest(text);
        setInput("");
        browserSetupTaskRef.current = text;
        void handle("/browser setup").catch((error) => {
          browserSetupTaskRef.current = undefined;
          setInput(text);
          addLine("error", error instanceof Error ? error.message : String(error));
        });
      },
    });
  };

  const runOfficeRequest = (text: string, withoutInstall = false) => {
    officeRequestBypassRef.current = { text, withoutInstall };
    setInput("");
    void handle(text).catch((error) => addLine("error", error instanceof Error ? error.message : String(error)));
  };

  const offerOfficeSupport = (text: string, status: OfficeSupportStatus) => {
    const repair = status.state === "broken";
    const keepRequest = (message: string) => {
      setInput(text);
      addLine("info", message);
    };
    setInput(text);
    // Lead-in BEFORE the modal (owner feedback: overlays pop abruptly).
    addLine("info", repair
      ? "The typed Office editor needs a quick repair before I can build that file. One choice:"
      : "To build a real Office file (.docx/.xlsx/.pptx) I use a small verified editor - a one-time ~35 MiB setup, no admin or MS Office needed. One choice:");
    setOverlay({
      title: repair ? "Repair Office support and continue?" : "Install Office support and continue?",
      description: repair
        ? "The typed Office component did not pass its checks. Neko can install a verified managed copy, then continue your saved request. An existing LibreOffice remains a separate PDF verifier."
        : "One-time typed editing setup: about 35 MiB from the official iOfficeAI release, verified before use. No administrator access or Microsoft Office is required. If LibreOffice is installed, Neko also uses it separately for PDF verification. Your request is saved.",
      search: false,
      showCount: false,
      items: [
        { id: "install", label: repair ? "Repair and continue" : "Install and continue", detail: "recommended - verify the download and resume this request automatically" },
        { id: "without", label: "Continue without installing", detail: "download nothing; Neko will try available local alternatives" },
      ],
      onCancel: () => keepRequest("Office setup cancelled. Your request is still in the input."),
      onSelect: (choice) => {
        setOverlay(null);
        if (choice.id === "without") {
          addLine("info", "Continuing without Office Support Pack; Neko will use available local alternatives.");
          return runOfficeRequest(text, true);
        }
        setInput("");
        busyRef.current = true;
        setBusy(true);
        void installOfficeSupport({ force: repair, notify: (message) => addLine("info", message) })
          .then(() => {
            busyRef.current = false;
            setBusy(false);
            officeInstallFailedRef.current = false; // a good install clears the "don't re-offer" latch
            addLine("info", "Office support is ready - continuing your saved request.");
            runOfficeRequest(text);
          })
          .catch((error) => {
            busyRef.current = false;
            setBusy(false);
            officeInstallFailedRef.current = true; // don't re-offer on the next matching prompt (no loop)
            keepRequest(`Office Support Pack failed: ${error instanceof Error ? error.message : error}. Continuing without it - submit again to proceed, or retry with /support office install.`);
            void drainQueued();
          });
      },
    });
  };

  const activateTask = (session: TaskSessionCoordinator<ChatTaskRuntime>) => {
    void adoptDisplay(Promise.resolve(session.active.runtime.display));
    const { agent, registry } = session.active.runtime;
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    // Approval grants belong to the preceding task's interactive lifetime, not this one.
    alwaysApproved.current.clear();
    gateChain.current = Promise.resolve();
    agentRef.current = agent;
    registryRef.current = registry;
    modeRef.current = registry.mode;
    setMode(registry.mode);
    taskSessionRef.current = session;
    if (taskLifecycle) taskLifecycle.activeSessionId = session.id;
    sessionIdRef.current = session.id;
    activeSessionCwdRef.current = session.active.root;
    pinnedTitleRef.current = "";
    titleLockedRef.current = false;
    titleTaskRef.current = trunc(session.active.label, 40);
    tabTitle(titleTaskRef.current, false);
    historyRef.current.length = 0;
    historyPos.current = 0;
    multilineRef.current = "";
    setPendingMulti(false);
    setInput("");
    pastedContentsRef.current.clear();
    pastedImagesRef.current.clear();
    browserRequestBypassRef.current = null;
    officeRequestBypassRef.current = null;
    browserSetupTaskRef.current = undefined;
    inflightRef.current = [];
    syncInflight();
    streamRef.current = "";
    reasoningRef.current = "";
    setTodos(recoverTodos(agent.messages));
    setStarted(true);
    const next: Line[] = [
      { id: idRef.current++, kind: "info", text: `Task ${session.active.label} (${session.active.id}) · session ${session.id}${session.contextMode ? " · structured context" : ""}` },

    ];
    setLines(next);
    // Ink Static is append-only. Remount it so the prior task's visible transcript cannot linger.
    setResizeKey((value) => value + 1);
    relayRef.current?.publish({ type: "snapshot", lines: next.map((line) => ({ ...line, text: line.text.slice(0, 200_000) })) }, { durable: true, reset: true });
    relayRef.current?.refresh();
  };

  const runTaskCommand = async (text: string) => {
    const [, operation = "status", ...arguments_] = text.trim().split(/\s+/);
    const argument = arguments_.join(" ").trim();
    const current = taskSessionRef.current;
    if (operation === "status") {
      return addLine("info", current
        ? `task session ${current.id}; active ${current.active.id} (${current.active.label}); root ${current.active.root}; context ${current.contextMode ?? "legacy"}`
        : "No active task session. /task new <label> starts one; /task resume <session-id> restores one.");
    }
    if (operation === "list") {
      return addLine("info", current
        ? current.tasks.map((task) => `${task.id === current.active.id ? "*" : " "} ${task.id}  ${task.label}`).join("\n")
        : "No active task session. Use /task resume <session-id> to restore a saved task session.");
    }
    if (!["new", "use", "resume"].includes(operation) || !argument) {
      return addLine("info", "usage: /task new <label> | use <task-id> | list | status | resume <session-id>");
    }
    if (taskTransitionRef.current || busyRef.current || compactingRef.current || (drainingQueuedRef.current && !queuedTaskDispatchRef.current)
      || queueRef.current.length || queuePausedForPickerRef.current || overlayOpenRef.current
      || controllerRef.current || gatePending.current || remoteApprovalRef.current
      || inflightRef.current.length || registryRef.current!.bashRunning() || voiceRef.current
      || feedbackRequestRef.current || awaitingKey) {
      return addLine("error", "Task switch blocked: finish the active turn, approval, voice, picker, and queued input first.");
    }
    taskTransitionRef.current = true;
    try {
      if (operation === "use") {
        if (!current) throw new Error("No active task session; use /task resume <session-id> first");
        await current.switchTask(argument);
        activateTask(current);
      } else if (operation === "new" && current) {
        const id = current.createTask(argument);
        await current.switchTask(id);
        activateTask(current);
      } else {
        if (current) throw new Error("A task session is already active; use /task new or /task use");
        // Legacy sessions stay in their own store. No old transcript or summary enters this task session.
        if (agentRef.current!.messages.length) await persist();
        await sessionWriterRef.current!.flush();
        const previousAgent = agentRef.current!;
        const options = {
          home: cfg.resolvedHome, root: process.cwd(), authorityId: "local",
          configId: taskSessionConfigId(cfg, yolo ? "auto" : cfg.mode), contextMode: taskSessionContextMode(cfg), runtimeFactory: createTaskRuntime,
        };
        const session = operation === "new"
          ? await createTaskSession({ ...options, label: argument })
          : await loadTaskSession({ ...options, sessionId: argument });
        activateTask(session);
        if (!provider) await previousAgent.currentProvider().dispose?.();
      }
    } catch (error) {
      if (error instanceof TaskSwitchCommittedError && current) {
        // The coordinator identifies the one post-commit failure: old runtime teardown.
        // Refresh from its trusted active state; never keep driving the now-inactive Agent.
        activateTask(current);
        addLine("error", `Task switched, but previous runtime cleanup failed: ${error.message}`);
      } else {
        addLine("error", `Task transition failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      taskTransitionRef.current = false;
      // Inputs typed during an asynchronous switch require an explicit decision before they run
      // against the newly selected task. The old queue must never cross tasks automatically.
      if (queueRef.current.length) {
        queuePausedForPickerRef.current = true;
        queuePauseNoticeShownRef.current = true;
        addLine("info", `${queueRef.current.length} queued input(s) held after task transition. Use /queue resume or /queue discard.`);
      }
    }
  };

  const handle = async (text: string, internal = false) => {
    if (!displaySettledRef.current) await displayReadyRef.current;
    if (taskTransitionRef.current) {
      addLine("error", "Task transition is in progress; input was not run.");
      return;
    }
    if (registryRef.current) cancelAutomaticDream(registryRef.current);
    if (/^\/task(?:\s|$)/.test(text)) return runTaskCommand(text);
    if (text.startsWith("#")) {
      const scope = registryRef.current!.taskScope;
      addLine("info", scope
        ? memoryTool({ action: "append", name: "notes.md", content: text.slice(1) }, registryRef.current!.memoryHome, scope)
        : rememberNote(text.slice(1)));
      return;
    }
    if (text === "/paste") {
      const ph = await pasteImage();
      if (ph) setInput((v) => (v ? v.trimEnd() + " " : "") + ph + " "); // token lands in the (empty) input, ready to compose around
      return;
    }
    if (text === "/rc" || text === "/remote-control") {
      if (rcRef.current) {
        rcRef.current.stop();
        rcRef.current = null;
        setRcOn(false);
        addLine("info", "remote control off");
      } else {
        try {
          const rc = await startRemoteControl(makeRemoteHandlers(), 4517, cfg.remoteBind);
          rcRef.current = rc;
          setRcOn(true);
          const loopback = cfg.remoteBind === "127.0.0.1" || cfg.remoteBind === "localhost";
          if (!loopback) addLine("info", `⚠ remote control is EXPOSED on ${cfg.remoteBind} - anyone on that network with the token can run code here. Use ONLY a trusted private network (Tailscale/VPN), never a public address.`);
          addLine("info", `remote control on${loopback ? " (local only)" : ""}: ${rc.url}\n  curl -s -H "Authorization: Bearer ${rc.token}" ${rc.url}/message -d '{"message":"hi"}'\n  stream: add -N -H "Accept: text/event-stream"  ·  GET /status  ·  POST /interrupt  ·  discovery: ~/.neko-core/remote.json`);
        } catch (e) {
          addLine("error", `remote control failed to start: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return;
    }
    // /coach - the photo shoot mode, in its own command because it is a DIFFERENT job from /relay
    // (which is "drive Neko from my phone"). It brings up the same paired transport underneath, then
    // hands you one thing: the link your phone films from. Discovery should not depend on noticing a
    // line inside another command's output.
    if (text === "/coach" || text.startsWith("/coach ")) {
      const arg = text.slice("/coach".length).trim().toLowerCase();
      if (arg === "stop" || arg === "off") {
        const voice = remoteVoiceRef.current;
        remoteVoiceRef.current = null;
        if (voice) { try { await voice.stop("coach ended"); } catch { /* already gone */ } }
        relayRef.current?.publish({ type: "coach-stop" });
        addLine("info", "coach stopped. The phone page releases its camera and microphone; /relay stays as it was.");
        return;
      }
      const url = relayScopeRef.current?.url || cfg.relayUrl;
      if (!url) return addLine("info", "coach needs a relay: set \"relay_url\" in config (see /relay), then run /coach again.");
      if (arg === "status") {
        // What every good auxiliary-CLI surface offers (Claude Code /rc, tailscale serve status):
        // show the link again AND whether the phone is actually filming - measured, not assumed.
        if (!relayRef.current) return addLine("info", "coach is not running - /coach starts it.");
        const p = loadOrCreateSessionPairing(relayScopeRef.current?.key ?? sessionIdRef.current, false);
        const link = `${url.replace(/\/+$/, "")}/camera/${encodeURIComponent(p.session)}#t=${p.token}&k=${p.secret}`;
        const since = coachLastFrameRef.current ? Math.round((Date.now() - coachLastFrameRef.current) / 1000) : -1;
        const filming = since >= 0 && since < 15;
        const voiceState = remoteVoiceRef.current?.snapshot().state;
        return addLine("info", [
          filming ? `coach: the phone is filming (last frame ${since}s ago)`
            : since >= 0 ? `coach: link is live; the phone stopped filming ${since}s ago`
              : "coach: link is live; the phone has not started filming yet",
          voiceState ? `voice on the phone: ${voiceState}` : "voice on the phone: not started ([ Giọng Neko ] there)",
          `  ${link}`,
        ].join("\n"), undefined, false);
      }
      try {
        if (!relayRef.current) {
          // Bring the transport up exactly the way /relay does, then keep going - the user asked for
          // the coach, not for a relay lecture.
          const pairing = loadOrCreateSessionPairing(sessionIdRef.current, false);
          const r = await startRemoteRelay(url, makeRemoteHandlers(), {
            session: pairing.session, token: pairing.token, secret: pairing.secret, hostId: relayHostIdRef.current,
          });
          relayRef.current = r;
          relayScopeRef.current = { key: sessionIdRef.current, hub: false, url };
        }
        const p = loadOrCreateSessionPairing(relayScopeRef.current?.key ?? sessionIdRef.current, false);
        const base = url.replace(/\/+$/, "");
        const link = `${base}/camera/${encodeURIComponent(p.session)}#t=${p.token}&k=${p.secret}`;
        const qr = qrMatrix(link);
        if (qr) addLine("info", qrToText(qr).split("\n").map((l) => "  " + l).join("\n"), undefined, false);
        addLine("info", [
          `Coach is ready - open this on the phone that will film:`,
          `  ${link}`,
          "",
          "On the phone: [ Bắt đầu ] starts the camera (Neko watches the framing and speaks a posing cue",
          "every few seconds) · [ Giọng Neko ] switches to Neko's own realtime voice, so you can talk back",
          "and interrupt · [ Đổi cam ] flips front/back.",
          "The camera and microphone start only when you tap, and stop when you leave the page.",
          "Here: /coach stop ends it · /voice status shows the live voice.",
        ].join("\n"), undefined, false);
      } catch (e) {
        addLine("error", `coach failed to start: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    if (text === "/relay" || text.startsWith("/relay ")) {
      const arg = text.slice("/relay".length).trim();
      const args = arg.split(/\s+/).filter(Boolean);
      const explicitHub = args[0] === "hub";
      if (explicitHub) args.shift();
      const activeScope = relayScopeRef.current;
      const hub = explicitHub || (!!relayRef.current && !!activeScope?.hub);
      const rotate = args.includes("new");
      const wantQr = args.includes("qr");
      const explicitUrl = args.find((x) => /^https?:\/\//i.test(x)) ?? "";
      const scopeKey = hub ? "hub" : sessionIdRef.current;
      const pairingFor = (fresh: boolean) => hub
        ? loadOrCreatePairing(fresh)
        : loadOrCreateSessionPairing(scopeKey, fresh);
      const pairingUrl = (base: string, p: { session: string; token: string; secret: string }) =>
        `${base}/${hub ? "hub" : "session"}/${encodeURIComponent(p.session)}#t=${p.token}&k=${p.secret}`;
      if (relayRef.current && wantQr) {
        // Reprint the pairing code for the RUNNING relay - do not restart it.
        const active = relayScopeRef.current ?? { key: sessionIdRef.current, hub: false, url: cfg.relayUrl };
        const p = active.hub ? loadOrCreatePairing(false) : loadOrCreateSessionPairing(active.key, false);
        const pair = `${active.url.replace(/\/+$/, "")}/${active.hub ? "hub" : "session"}/${encodeURIComponent(p.session)}#t=${p.token}&k=${p.secret}`;
        const qr = qrMatrix(pair);
        if (qr) addLine("info", qrToText(qr).split("\n").map((l) => "  " + l).join("\n"), undefined, false);
        addLine("info", `relay session ${relaySessionCode(p.session)} - open: ${pair}`, undefined, false);
        return;
      }
      if (relayRef.current) {
        relayRef.current.stop();
        relayRef.current = null;
        relayScopeRef.current = null;
        if (!rotate && !explicitHub && !explicitUrl) { // bare /relay = off; scoped/configured commands restart
          addLine("info", "relay off");
          return;
        }
      }
      const url = explicitUrl || activeScope?.url || cfg.relayUrl;
      if (!url) {
        addLine("info", "usage: /relay [<url>|new|qr] - share this session. /relay hub opts into one broad multi-session pairing.");
        return;
      }
      try {
        // Default = one least-privilege capability per Neko conversation. /relay hub deliberately reuses
        // the old broad pairing. The E2E secret remains in the URL fragment and never reaches the Worker.
        if (rotate) {
          const old = pairingFor(false);
          const revoked = await revokeRemoteRelay(url, old);
          if (!revoked) addLine("info", "old relay capability could not be revoked (it may already be offline); the replacement still uses fresh keys");
        }
        const pairing = pairingFor(rotate);
        const r = await startRemoteRelay(url, makeRemoteHandlers(), {
          session: pairing.session,
          token: pairing.token,
          secret: pairing.secret,
          hostId: relayHostIdRef.current,
        });
        relayRef.current = r;
        relayScopeRef.current = { key: scopeKey, hub, url };
        const base = url.replace(/\/+$/, "");
        const pair = pairingUrl(base, pairing);
        const live = r.transport() === "ws";
        const snapshot = lines.filter((line) => !relaySetupLine(line)).slice(-1000).map((line) => ({ ...line, text: line.text.slice(0, 200_000) }));
        while (snapshot.length > 1 && JSON.stringify(snapshot).length > 1_000_000) snapshot.shift();
        r.publish({ type: "snapshot", lines: snapshot }, { durable: true, reset: true });
        addLine("info", `relay session ${relaySessionCode(r.session)} on - ${live ? "live mirror + control" : "compat control"}, E2E encrypted${hub ? ". hub access covers every joined Neko session" : ""}.`, undefined, false);
        if (wantQr) {
          const qr = qrMatrix(pair);
          if (qr) addLine("info", qrToText(qr).split("\n").map((l) => "  " + l).join("\n"), undefined, false);
        }
        const cameraLink = `${base}/camera/${encodeURIComponent(pairing.session)}#t=${pairing.token}&k=${pairing.secret}`;
        addLine("info", `open this session: ${pair}\n  camera coach (posing cues on the phone): ${cameraLink}\n  /relay qr: show code  /relay new: rotate${hub ? "" : "  /relay hub: session switcher"}`, undefined, false);
      } catch (e) {
        addLine("error", `relay failed to start: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    if (text === "/voice" || text.startsWith("/voice ")) {
      const action = text.slice("/voice".length).trim().toLowerCase();
      if (!action) { openVoicePicker(); return; }
      if (action === "start") {
        // WebRTC browser transport is the recommended default (research 2026-07-29: automatic
        // playout/truncation, no 400ms native queue; native stays an explicit picker choice).
        await beginVoice("browser");
        return;
      }
      if (action === "stop" || action === "off") { await stopVoice(); return; }
      if (action === "mute" || action === "unmute") {
        const voice = voiceRef.current;
        if (!voice) return addLine("info", "voice is not running - use /voice start");
        try { voice.setMuted(action === "mute"); }
        catch (error) { addLine("error", error instanceof Error ? error.message : String(error)); }
        return;
      }
      if (action === "status") {
        const snap = voiceRef.current?.snapshot();
        if (!snap) return addLine("info", "voice: stopped - use /voice to choose Neko conversational voice, ChatGPT, or dictation");
        const seconds = snap.startedAt ? Math.floor((Date.now() - snap.startedAt) / 1000) : 0;
        return addLine("info", `voice: ${snap.state}${snap.protocol ? ` ${snap.protocol.toUpperCase()}` : ""} - ${Math.floor(seconds / 60)}m ${seconds % 60}s\nremaining voice quota is not exposed; API billing fallback is disabled`);
      }
      return addLine("info", "usage: /voice [start|stop|mute|unmute|status]");
    }
    if (text === "/live" || text.startsWith("/live ")) {
      const rawArg = text.slice("/live".length).trim();
      const arg = rawArg.toLowerCase();
      if (arg === "stop" || arg === "off") {
        const live = liveRef.current;
        liveRef.current = null;
        if (!live) return addLine("info", "Neko Live is not running - use /live [guide|background|dry-run|drive]");
        await live.stop();
        return addLine("info", "Neko Live stopped.");
      }
      if (arg === "status") {
        const live = liveRef.current;
        if (!live) return addLine("info", "live: stopped - use /live [guide|background|dry-run|drive]");
        const pinned = live.pinnedWindowTitle();
        return addLine("info", `live: running (mode=${live.currentMode()}, policy=${cfg.computerUseInputPolicy}, voice=${live.isVoiceActive() ? "on" : "off"}, pinned=${pinned ?? "none"})`);
      }
      if (arg === "voice") {
        const live = liveRef.current;
        if (!live) return addLine("info", "start Neko Live first with /live, then toggle /live voice");
        await live.toggleVoice();
        return addLine("info", `live voice -> ${live.isVoiceActive() ? "on" : "off"}`);
      }
      if (arg === "unpin") {
        const live = liveRef.current;
        if (!live) return addLine("info", "Neko Live is not running.");
        return addLine("info", live.unpinWindow());
      }
      if (arg.startsWith("private ") || arg.startsWith("pin ")) {
        const selector = rawArg.replace(/^(?:private|pin)\s+/i, "").trim();
        if (!selector) return addLine("info", "usage: /live private <window title>");
        const live = liveRef.current;
        if (live) {
          try { return addLine("info", await live.pinWindowBySelector(selector)); }
          catch (err) { return addLine("error", err instanceof Error ? err.message : String(err)); }
        }
        if (voiceRef.current) {
          return addLine("info", "Voice is active. Run /voice stop before starting /live.");
        }
        const runtime = new NekoLiveRuntime(cfg, {
          mode: "background",
          privateWindow: selector,
          onLog: (line) => addLine("info", line),
          onClosed: () => {
            if (liveRef.current === runtime) {
              liveRef.current = null;
              addLine("info", "Neko Live companion closed.");
            }
          },
        });
        liveRef.current = runtime;
        try {
          await runtime.start();
          return addLine("info", `Neko Live started pinned to "${runtime.pinnedWindowTitle() ?? selector}" (UIA-only).`);
        } catch (err) {
          liveRef.current = null;
          await runtime.stop();
          return addLine("error", err instanceof Error ? err.message : String(err));
        }
      }
      const nextMode = arg || "guide";
      if (nextMode !== "guide" && nextMode !== "background" && nextMode !== "dry-run" && nextMode !== "drive") {
        return addLine("info", "usage: /live [guide|background|dry-run|drive|private <app>|unpin|voice|stop|status]");
      }
      if (liveRef.current) {
        const switched = liveRef.current.setMode(nextMode);
        return addLine("info", switched.message);
      }
      if (voiceRef.current) {
        return addLine("info", "Voice is active. Run /voice stop before starting /live.");
      }
      const runtime = new NekoLiveRuntime(cfg, {
        mode: nextMode,
        onLog: (line) => addLine("info", line),
        onClosed: () => {
          if (liveRef.current === runtime) {
            liveRef.current = null;
            addLine("info", "Neko Live companion closed.");
          }
        },
      });
      liveRef.current = runtime;
      try {
        await runtime.start();
        addLine(
          "info",
          `Neko Live started (${runtime.currentMode()}, policy=${cfg.computerUseInputPolicy}). ` +
          "Use the floating Companion HUD, press Ctrl+Alt+N to focus composer, Double-Esc to stop, or /live stop.",
        );
      } catch (error) {
        if (liveRef.current === runtime) liveRef.current = null;
        await runtime.stop();
        addLine("error", `Neko Live failed to start: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    if (text === "/login") {
      if (taskSessionRef.current) return addLine("info", "Login changes are unavailable in a scoped task session; exit and resume it with a matching profile.");
      // Provider first, auth route second. OpenAI deliberately appears ONCE here; only after choosing
      // it do we distinguish ChatGPT subscription OAuth from pay-as-you-go API-key auth.
      const activate = (profile: string) => {
        setActiveProfile(profile);
        cfg.adopt(loadConfig({ profile }));
        agentRef.current?.setProvider(getProvider(cfg));
        agentRef.current?.setMaxContextTokens(cfg.contextWindow);
      };
      async function withLogin<T>(label: string, task: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
        const controller = new AbortController();
        controllerRef.current = controller;
        busyRef.current = true;
        setBusy(true);
        try {
          return { ok: true, value: await task(controller.signal) };
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") addLine("info", "(login cancelled)");
          else addLine("error", `${label} failed: ${error instanceof Error ? error.message : error}`);
          return { ok: false };
        } finally {
          if (controllerRef.current === controller) controllerRef.current = null;
          busyRef.current = false;
          setBusy(false);
        }
      }
      const apiProfiles = new Set<string>();
      for (const [name, profile] of Object.entries(cfg.profiles)) {
        if (profile.auth === "chatgpt_oauth" || profile.auth === "gemini_oauth" || profile.auth === "grok_oauth" || profile.auth === "kimi_oauth" || profile.auth === "opencode_oauth" || profile.auth === "cline_oauth" || profile.auth === "none") continue;
        try { if (loadConfig({ profile: name }).apiKey) apiProfiles.add(name); } catch { /* status only */ }
      }
      const openAuthRoutes = (family: string) => {
        const routes = authChoices(cfg, family, { chatgpt: hasChatGptCredentials(), gemini: hasGeminiCredentials(), grok: hasGrokCredentials(), kimi: hasKimiCredentials(), opencode: hasOpenCodeCredentials(), cline: hasClineCredentials(), apiProfiles });
        const selectRoute = async (route: { id: string }) => {
          setOverlay(null);
          const profile = cfg.profiles[route.id];
          if (profile?.provider === "gemini_cli" && discoverGeminiCli().state !== "ready") {
            setOverlay({
              title: `${profile.label || "Gemini"} needs the optional Gemini CLI Support Pack.`,
              items: [
                { id: "install", label: "Install and continue", detail: "Official Google bundle; about 55 MiB download / 200 MiB disk. No admin. Remove later with /support." },
                { id: "cancel", label: "Not now", detail: "Keep the current provider; download nothing" },
              ],
              onSelect: (choice) => {
                setOverlay(null);
                if (choice.id !== "install") return addLine("info", "Gemini CLI Support Pack installation cancelled; current provider unchanged.");
                setBusy(true);
                void installGeminiSupportPack({ notify: (message) => addLine("info", message) })
                  .then(async () => {
                    addLine("info", "Gemini CLI Support Pack is ready. Continuing setup... Manage or remove it anytime with /support.");
                    await selectRoute(route);
                  })
                  .catch((error) => addLine("error", `Gemini CLI Support Pack failed: ${error instanceof Error ? error.message : error}. Check the connection and choose Google again to retry.`))
                  .finally(() => setBusy(false));
              },
            });
            return;
          }
          if (profile?.auth === "chatgpt_oauth") {
            addLine("info", "Opening ChatGPT Plus/Pro sign-in in your browser...");
            const result = await withLogin("ChatGPT sign-in", (signal) => loginChatGpt({
              notify: (message) => addLine("info", message),
              signal,
            }));
            if (result.ok) {
              activate(route.id);
              addLine("info", "OpenAI connected with ChatGPT Plus/Pro. Subscription quota is active; API billing is not used. Type /model to choose a model.");
            }
            return;
          }
          if (profile?.auth === "gemini_oauth") {
            const result = await withLogin("Gemini sign-in", async (signal) => {
              await loginGemini((message) => addLine("info", message), signal);
              return true;
            });
            if (result.ok) {
              activate(route.id);
              addLine("info", "Google connected through Gemini Code Assist Standard/Enterprise. Type /model to choose an available model.");
            }
            return;
          }
          if (profile?.auth === "kimi_oauth") {
            addLine("info", "Opening official Kimi Code device sign-in in your browser...");
            const result = await withLogin("Kimi sign-in", (signal) => loginKimi({
              notify: (message) => addLine("info", message),
              signal,
            }));
            if (result.ok) {
              activate(route.id);
              addLine("info", "Kimi Code connected. Neko owns and refreshes this session; no API key or proxy is used. Type /model to load your account catalog.");
            }
            return;
          }
          if (profile?.auth === "grok_oauth") {
            addLine("info", "Opening official xAI device sign-in for Grok in your browser...");
            const result = await withLogin("Grok sign-in", (signal) => loginGrok({
              notify: (message) => addLine("info", message),
              openUrl: openUrl ?? openBrowser,
              signal,
            }));
            if (result.ok) {
              const credentials = result.value;
              activate(route.id);
              addLine("info", `Grok connected${credentials.email ? ` as ${credentials.email}` : ""}. Neko owns and refreshes this subscription session; XAI_API_KEY billing remains separate. Type /model to load the account catalog.`);
            }
            return;
          }
          if (profile?.auth === "opencode_oauth") {
            addLine("info", "Opening official OpenCode Console device sign-in in your browser...");
            const result = await withLogin("OpenCode sign-in", (signal) => loginOpenCode({
              notify: (message) => addLine("info", message),
              openUrl: openUrl ?? openBrowser,
              signal,
            }));
            if (result.ok) {
              const credentials = result.value;
              activate(route.id);
              addLine("info", `OpenCode Console connected as ${credentials.email}${credentials.orgName ? ` (${credentials.orgName})` : ""}. Neko owns and refreshes this session; type /model to load the account catalog.`);
            }
            return;
          }
          if (profile?.auth === "cline_oauth") {
            addLine("info", "Opening official Cline Account device sign-in in your browser...");
            const result = await withLogin("Cline sign-in", (signal) => loginCline({
              notify: (message) => addLine("info", message),
              openUrl: openUrl ?? openBrowser,
              signal,
            }));
            if (result.ok) {
              const credentials = result.value;
              activate(route.id);
              addLine("info", `Cline Account connected${credentials.email ? ` as ${credentials.email}` : ""}. Neko owns and refreshes this session; the separate CLINE_API_KEY route remains untouched. Type /model to load the live catalog.`);
            }
            return;
          }
          if (route.id === "opencode") {
            const url = "https://opencode.ai/zen";
            addLine("info", `Opening OpenCode Zen to sign in, add pay-as-you-go billing, and copy an API key: ${url}`);
            (openUrl ?? openBrowser)(url);
          }
          activate(route.id);
          setAwaitingKey(true);
          addLine("info", `${profile?.label || route.id}: paste the API key, then Enter (input hidden). Empty Enter cancels without removing the old key.`);
        };
        if (family !== "openai" && routes.length === 1) {
          void selectRoute(routes[0]);
          return;
        }
        setOverlay({
          title: family === "openai" ? "OpenAI - choose how to sign in" : family === "google" ? "Google - choose how to sign in" : family === "xai" ? "xAI - choose subscription or API" : family === "zai" ? "Z.AI - choose API route" : family === "opencode" ? "OpenCode - choose how to sign in" : family === "cline" ? "Cline - choose account or API key" : `Sign in to ${family}`,
          items: routes,
          onSelect: (route) => { void selectRoute(route); },
        });
      };
      setOverlay({
        title: "Sign in - choose a provider",
        items: providerChoices(cfg, true),
        onSelect: (it) => {
          setOverlay(null);
          openAuthRoutes(it.id);
        },
      });
      return;
    }
    if (text === "/logout") {
      if (taskSessionRef.current) return addLine("info", "Logout changes are unavailable in a scoped task session; exit it first, then use /logout.");
      if (voiceRef.current) await stopVoice("logout", false);
      if (cfg.usesChatGptAuth) {
        addLine("info", `${clearChatGptCredentials()} OpenAI API keys were left untouched.`);
        // Replacing the provider also disposes a live Codex App Server, so an in-memory external
        // token cannot survive /logout until process exit.
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      if (cfg.usesGeminiAuth) {
        addLine("info", `${clearGeminiCredentials()}. ChatGPT sign-in and API keys were left untouched.`);
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      if (cfg.usesKimiAuth) {
        addLine("info", `${clearKimiCredentials()} Kimi API keys and other provider sessions were left untouched.`);
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      if (cfg.usesGrokAuth) {
        addLine("info", `${clearGrokCredentials()} XAI_API_KEY and other provider sessions were left untouched.`);
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      if (cfg.usesOpenCodeAuth) {
        addLine("info", `${clearOpenCodeCredentials()} OpenCode Zen service-account keys and other provider sessions were left untouched.`);
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      if (cfg.usesClineAuth) {
        addLine("info", `${clearClineCredentials()} CLINE_API_KEY and other provider sessions were left untouched.`);
        agentRef.current?.setProvider(getProvider(cfg));
        return;
      }
      const keyEnvs = cfg.profileKeyEnvs;
      const hadEnvironmentKey = Boolean(process.env.NEKO_API_KEY || keyEnvs.some((name) => process.env[name]));
      delete process.env.NEKO_API_KEY;
      for (const name of keyEnvs) delete process.env[name];
      const profile = cfg.profile;
      const result = clearApiKey(profile ?? undefined);
      cfg.adopt(loadConfig({ profile: profile ?? undefined }));
      agentRef.current?.setProvider(getProvider(cfg));
      addLine("info", `${result}. ChatGPT sign-in and other provider keys were left untouched.` +
        (hadEnvironmentKey ? " This process forgot the environment key; remove it from your shell settings to keep it logged out after restart." : ""));
      return;
    }
    // /auto <goal>: closed-loop — work + self-review until done (bounded). Runs as a busy turn.
    const loopGoal = /^\/auto\s+([\s\S]+)/.exec(text)?.[1]?.trim() || null;
    if (text.startsWith("/") && !loopGoal) {
      if (/^\/support(?:\s|$)/.test(text) && voiceRef.current) await stopVoice("support management", true);
      // Bare /browser is a state-aware entry point: ready means status, a connected extension means
      // wait for the explicit tab attachment, and every earlier state opens the one-time setup. The user
      // never has to learn the setup/status subcommands just to complete a browser task.
      let slashText = text;
      if (text === "/browser" && !cfg.mcpServers.browser) {
        const stage = browserBridgeStage();
        if (stage === "extension_connected") {
          offerBrowserAttach("");
          return;
        }
        if (stage !== "tab_attached") slashText = "/browser setup";
      }
      const opensBrowserGuide = /^\/browser\s+(?:setup|install)$/.test(slashText);
      const browserTask = opensBrowserGuide ? browserSetupTaskRef.current : undefined;
      if (opensBrowserGuide) browserSetupTaskRef.current = undefined;
      if (slashText === "/clear") {
        await persist();
        await displayRef.current?.reset();
        displayGeneration.current++;
        displayOlderRef.current = null;
        resetHistoryScroll.current?.();
        setHistoryLoading(false);
      }
      await runSlashCommand(slashText, {
        cfg,
        agent: agentRef.current!,
        registry: registryRef.current!,
        busy,
        queue: queueRef.current,
        addLine,
        setLines: (next) => {
          setLines(next);
          relayRef.current?.publish({ type: "snapshot", lines: next.map((line) => ({ ...line, text: line.text.slice(0, 200_000) })) }, { durable: true, reset: true });
        },
        nextId: () => idRef.current++,
        setOverlay,
        installChatGptSupport: async (options) => {
          const controller = new AbortController();
          controllerRef.current = controller;
          busyRef.current = true;
          setBusy(true);
          try { return await installCodexSupportPack({ ...options, signal: controller.signal }); }
          finally {
            if (controllerRef.current === controller) controllerRef.current = null;
            busyRef.current = false;
            setBusy(false);
          }
        },
        feedbackDiagnostics: () => feedbackRuntimeDiagnostics(cfg),
        feedbackLog: () => [
          ...feedbackSessionLog(agentRef.current!.messages),
          ...lines.filter((line) => line.kind === "error" || line.kind === "info"),
        ],
        previewFeedback: (text, onClose) => {
          setViewer(text.split("\n").map((line) => ({ id: idRef.current++, kind: "info", text: line })));
          feedbackPreviewCloseRef.current = onClose;
        },
        submitFeedback: async (report, savedPath) => {
          if (busyRef.current) { addLine("info", `Feedback NOT sent: another operation is active. Local copy: ${savedPath}`); return; }
          const controller = new AbortController();
          feedbackRequestRef.current = controller;
          controllerRef.current = controller;
          busyRef.current = true;
          setBusy(true);
          addLine("info", "Sending reviewed feedback... Esc cancels waiting; an uploaded report may still be delivered.");
          try {
            const outcome = await sendFeedback(report, controller.signal);
            if (feedbackRequestRef.current !== controller) return;
            const status = outcome === "accepted" ? "Feedback accepted by the email service. Inbox delivery is not independently confirmed."
              : outcome === "rejected" || outcome === "not_sent" ? "Feedback was not accepted for sending. You can attach the saved report manually."
              : "Feedback delivery is unconfirmed. It may still arrive; do not resend automatically.";
            addLine("info", `${status}\nReport: ${report.reportId}\nLocal copy: ${savedPath}`);
          } finally {
            if (controllerRef.current === controller) controllerRef.current = null;
            if (feedbackRequestRef.current === controller) {
              feedbackRequestRef.current = null;
              busyRef.current = false;
              setBusy(false);
              void drainQueued();
            }
          }
        },
        setBusy,
        setQueued,
        resumeInto,
        currentSessionId: sessionIdRef.current,
        persistSession: persist,
        runText: handle,
        compact: runCompaction,
        openTranscript,
        copy: copyTranscript,
        setFps: applyFps,
        setTitle: applyTitle,
        setupBrowser,
        exit: async () => { await persist(); exit(); },
      });
      if (["/compact", "/clear", "/reset", "/rewind"].includes(slashText)) await persist();
      if (opensBrowserGuide && readBrowserCapability()) offerBrowserAttach(browserTask ?? "");
      relayRef.current?.refresh();
      return;
    }

    const bypassBrowserSetup = browserRequestBypassRef.current === text;
    if (bypassBrowserSetup) browserRequestBypassRef.current = null;
    else if (!voiceTurnRef.current && !cfg.mcpServers.browser && setupBrowser && isInteractiveBrowserRequest(text)) {
      const status = readBrowserBridgeStatus();
      if (!status?.online || !status.attached) {
        offerBrowserSetup(text);
        return;
      }
    }

    const officeBypass = officeRequestBypassRef.current?.text === text ? officeRequestBypassRef.current : null;
    if (officeBypass) officeRequestBypassRef.current = null;
    else if (!voiceTurnRef.current && matchesSkill("office-artifacts", loopGoal ?? text)) {
      const status = officeSupportStatus();
      if (status.state !== "ready") {
        // After a failed install this session, don't nag - proceed WITHOUT the pack (the model uses
        // a local fallback or reports the exact limitation). /support office install retries.
        if (officeInstallFailedRef.current) return runOfficeRequest(text, true);
        offerOfficeSupport(text, status);
        return;
      }
    }

    if (voiceRef.current && !voiceTurnRef.current) {
      addLine("info", "Voice is active. Use /voice stop before starting a separate text turn, or keep speaking in the voice tab.");
      return;
    }

    const skillInstruction = loopGoal ?? text;
    const mentions = loopGoal ? [] : [...new Set(text.match(/@\S+/g) ?? [])];
    const imgIds = [...new Set([...text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1])))]
      .filter((id) => pastedImagesRef.current.has(id));
    const imgPairs = imgIds.map((id) => ({ id, url: pastedImagesRef.current.get(id)! }));
    const plan = planTurnCapabilities({
      rawUserText: skillInstruction,
      source: internal ? "controller" : "user",
      imageCount: imgPairs.length,
      attachmentCount: mentions.length,
      root: registryRef.current!.root,
      home: cfg.resolvedHome,
    });
    const turnLease = registryRef.current!.enterTurn({
      name: plan.profile,
      allowedTools: plan.allowedTools,
      allowBackgroundBash: plan.allowBackgroundBash,
      editTarget: plan.editTarget,
      bashPolicy: plan.bashPolicy,
      reason: plan.reason,
    });
    const turnStart = Date.now();
    let turnCompleted = false;
    let preparingChatGpt = false;
    try {
      // Lock synchronously before the first asynchronous @file/vision preparation. Input arriving from
      // the terminal, phone, or side panel now joins the FIFO and is classified only after cleanup.
      busyRef.current = true;
      setBusy(true);
      interruptedBannerShownRef.current = false;
      turnStartedAtRef.current = turnStart;
      relayRef.current?.refresh();
      const controller = new AbortController();
      controllerRef.current = controller;
      if (!titleLockedRef.current && !titleTaskRef.current) titleTaskRef.current = trunc(skillInstruction, 40);
      tabTitle(titleTaskRef.current || "Neko Core", true);
      turnInStartRef.current = agentRef.current!.cost.promptTokens;
      turnOutStartRef.current = agentRef.current!.cost.completionTokens;
      turnCallsStartRef.current = agentRef.current!.cost.calls;
      liveUsageRef.current = null;
      turnGeneratedCharsRef.current = 0;
      usageSnapshotCharsRef.current = 0;
      verbRef.current = VERBS[Math.floor(Math.random() * VERBS.length)];
      setStarted(true);
      registryRef.current!.clearCheckpoint();
      preparingChatGpt = true;
      await prepareChatGptSupport?.(cfg, controller.signal, (message) => addLine("info", message));
      preparingChatGpt = false;

      // @file mentions expand only after the host has fixed the turn policy from the raw envelope.
      let toSend = skillInstruction;
      if (officeBypass?.withoutInstall) {
        toSend += "\n\n[Neko UI: The user explicitly chose to continue without installing Office Support Pack. Do not offer installation again in this turn; use an available local fallback or report the exact limitation.]";
      }
      for (const mention of mentions) {
        const path = mention.slice(1).replace(/[)\].,;:]+$/, "");
        if (!path) continue;
        const result = await registryRef.current!.execute("read_file", { path }, controller.signal);
        toSend += `\n\n[@${path}]\n${isText(result) ? result : "[image attachment]"}`;
      }

      // Images travel as inline tokens. Captioning cannot affect capability or skill/workflow routing.
      imgIds.forEach((id) => pastedImagesRef.current.delete(id));
      let imgs = imgPairs;
      // Keep slash-command identity in the transcript for controller resumes (/continue), while the
      // model still receives the full NL instruction (same pattern as /auto).
      addLine("user", loopGoal ? `/auto ${loopGoal}` : (internal && text === CONTINUE_PROMPT ? "/continue" : text));
      if (imgPairs.length && !cfg.vision) {
        imgs = [];
        const vm = cfg.visionModel;
        for (const { id, url } of imgPairs) {
          let block: string;
          if (!vm) {
            block = `[Image #${id}: attached, but the active model cannot see images and no vision_model is configured - set "vision": true (vision-capable model) or "vision_model" in config]`;
            addLine("info", `[Image #${id}] cannot be read: set vision_model in config (or vision: true on a vision-capable model)`);
          } else {
            addLine("info", `reading [Image #${id}] with ${vm.split("/").pop()}...`);
            try {
              block = `[Image #${id}, read by ${vm}]\n${await describeImage(cfg, url)}\n[end of image #${id}]`;
            } catch (e) {
              block = `[Image #${id}: the vision read failed - ${e instanceof Error ? e.message : String(e)}]`;
              addLine("error", `[Image #${id}] vision read failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
          toSend = toSend.split(`[Image #${id}]`).join(block);
        }
      }

      applySkillPolicyForTurn(registryRef.current!, skillInstruction, registryRef.current!.root, cfg.resolvedHome);
      const matched = matchedTurnContext(skillInstruction, registryRef.current!, cfg.resolvedHome, 3, {
        pstack: cfg.pstackEnabled && !internal,
      });
      agentRef.current!.setTurnSystemContext(matched.text);
      for (const name of matched.skills) addLine("info", `skill: ${name}`);
      if (matched.workflow) addLine("info", `workflow: ${matched.workflow}`);

      const estimatedUser = imgs.length
        ? [{ role: "user", content: [{ type: "text", text: toSend }, ...imgs.map((image) => ({ type: "image_url", image_url: { url: image.url } }))] }]
        : [{ role: "user", content: toSend }];
      turnInputEstimateRef.current = estimateRequestTokens(
        [...agentRef.current!.messages, ...estimatedUser],
        registryRef.current!.schemas(),
      );
      bindAutomaticDream({ cfg, registry: registryRef.current!, sessionId: sessionIdRef.current });
      const result = loopGoal
        ? await agentRef.current!.runUntilDone(loopGoal, { signal: controller.signal })
        : await agentRef.current!.runResilient(toSend, {
            signal: controller.signal,
            images: imgs.length ? imgs : undefined,
            internal,
          });
      // Include progressive <Static> commits: streamRef alone is only the live remainder, so a long
      // answer that already flushed paragraphs would look "unstreamed" and the full result would reprint.
      const streamedSegment = streamedAssistantSegment(progressiveAssistRef.current, streamRef.current);
      flushStream();
      if (result === "[interrupted]") {
        // Tool body already painted `(interrupted)` — do not stack a second banner (raise-bar-11).
        if (!interruptedBannerShownRef.current) addLine("info", "(interrupted)");
        interruptedBannerShownRef.current = true;
        // Keep the durable checklist visible across Esc; rehydrate from the trajectory if needed.
        const live = registryRef.current!.todos;
        const todosNow = live.length ? live : recoverTodos(agentRef.current!.messages);
        if (todosNow.length) {
          registryRef.current!.todos = todosNow;
          setTodos([...todosNow]);
        }
      }
      else {
        if (agentRef.current!.completionStatus.reason === "outcome_unverified" && result.trim()) addLine("error", result);
        else if (shouldAppendFinalAssistant(streamedSegment, result)) addLine("assistant", result);
        const secs = Math.round((Date.now() - turnStart) / 1000);
        // Whole-turn tokens split by direction (input up / output down), matching the live spinner.
        const inTok = Math.max(0, agentRef.current!.cost.promptTokens - turnInStartRef.current);
        const outTok = Math.max(0, agentRef.current!.cost.completionTokens - turnOutStartRef.current);
        const calls = Math.max(0, agentRef.current!.cost.calls - turnCallsStartRef.current);
        const lastPrompt = agentRef.current!.cost.lastPrompt;
        const lastCached = agentRef.current!.cost.lastCached;
        const est = estimateRequestTokens(agentRef.current!.messages, registryRef.current!.schemas());
        const liveCtx = effectiveContextTokens(lastPrompt, est);
        const cache = lastCached > 0
          ? ` · cache ${UP}${fmtTok(lastCached)} (${Math.round((100 * lastCached) / Math.max(1, liveCtx))}%)`
          : "";
        const last = calls > 0
          ? ` · last context ${UP}${fmtTok(liveCtx)} ${DOWN}${fmtTok(agentRef.current!.cost.lastCompletion)}${cache}`
          : " · provider usage unavailable";
        addLine("info", `${verbRef.current} for ${fmtDuration(secs)} · turn total ${UP}${fmtTok(inTok)} ${DOWN}${fmtTok(outTok)} tokens` +
          (calls > 1 ? ` across ${calls} model calls` : "") + last);
      }
      // Auto-compact on live context (max of provider last-prompt and local estimate). Compat
      // endpoints that under-report lastPrompt would otherwise never auto-compact.
      const compactUsed = effectiveContextTokens(
        agentRef.current!.cost.lastPrompt,
        estimateRequestTokens(agentRef.current!.messages, registryRef.current!.schemas()),
      );
      if (result !== "[interrupted]" && compactUsed > COMPACT_AT * cfg.contextWindow) {
        await runCompaction("auto");
      }
      turnCompleted = result !== "[interrupted]" && agentRef.current!.completionStatus.ok;
      if (turnCompleted && !internal && (!provider || automaticDreamProvider)) {
        await persist();
        const dreamRegistry = registryRef.current!;
        const dreamSession = sessionIdRef.current;
        scheduleAutomaticDream({ cfg, registry: dreamRegistry, agent: agentRef.current!,
          sessionId: dreamSession, providerFactory: automaticDreamProvider,
          taskInput: taskSessionRef.current ? () => taskSessionRef.current!.dreamInput() : undefined,
          notify: message => {
            if (compactionMountedRef.current && registryRef.current === dreamRegistry && sessionIdRef.current === dreamSession) addLine("info", message.trim());
          } });
      }
    } catch (error) {
      flushStream();
      if (preparingChatGpt) setInput(text);
      const msg = error instanceof Error ? error.message : String(error);
      // The user's own Esc (an AbortError that threw from compact()/a provider call instead of the loop
      // returning "[interrupted]") isn't an error to alarm them with — show it like a normal interrupt.
      // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
      if ((error as any)?.name === "AbortError" || /aborted by user/i.test(msg)) {
        if (!interruptedBannerShownRef.current) addLine("info", "(interrupted)");
        interruptedBannerShownRef.current = true;
        const live = registryRef.current!.todos;
        const todosNow = live.length ? live : recoverTodos(agentRef.current!.messages);
        if (todosNow.length) {
          registryRef.current!.todos = todosNow;
          setTodos([...todosNow]);
        }
      } else addLine("error", msg);
    } finally {
      registryRef.current!.setSkillPolicyForTurn(undefined);
      turnLease.close();
      try { agentRef.current!.clearTurnSystemContext(); }
      catch (error) { addLine("error", `turn context reset failed: ${error instanceof Error ? error.message : String(error)}`); }
      busyRef.current = false;
      turnStartedAtRef.current = 0;
      setBusy(false);
      relayRef.current?.refresh();
      tabTitle(titleTaskRef.current || "Neko Core", false); // the cat returns, the dot stops
      if (inflightRef.current.length) { inflightRef.current = []; syncInflight(); } // drop any un-resulted (aborted) blinking lines
      controllerRef.current = null;
      let persisted = true;
      try {
        await persist();
        persistErrorShownRef.current = false;
      } catch (error) {
        persisted = false;
        if (!persistErrorShownRef.current) {
          persistErrorShownRef.current = true;
          addLine("error", `session checkpoint failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (turnCompleted && persisted && cfg.completionSound && !voiceTurnRef.current) ringCompletion();
      void drainQueued();
    }
  };

  voiceTurnRunnerRef.current = async (text: string) => {
    if (busyRef.current) throw new Error("Neko is still handling the previous voice turn");
    if (compactingRef.current || drainingQueuedRef.current || overlayOpenRef.current || queuePausedForPickerRef.current) throw new Error("Neko is still handling queued input");
    const before = agentRef.current!.messages.length;
    voiceTurnRef.current = true;
    try {
      await handle(text);
      const added = agentRef.current!.messages.slice(before);
      const reply = [...added].reverse().find((message) => message.role === "assistant")?.content;
      return isText(reply) ? reply : reply ? contentToText(reply) : "";
    } finally {
      voiceTurnRef.current = false;
    }
  };

  // Side panel input shares the terminal's one FIFO. Never poll and start a second handle(): the
  // agent message list, tools, approvals and stream all belong to exactly one turn at a time.
  if (bridgeHolder) bridgeHolder.onPrompt = (prompt: string) => {
    const text = prompt.trim();
    if (!text) return;
    if (text === "/queue resume") { if (!resumePausedQueue()) queueActionUnavailable(); return; }
    if (text === "/queue discard") { if (!discardPausedQueue("by request")) queueActionUnavailable(); return; }
    if (!displaySettledRef.current || busyRef.current || compactingRef.current || drainingQueuedRef.current || overlayOpenRef.current || queuePausedForPickerRef.current) {
      queueRef.current.push(text);
      setQueued(queueRef.current.length);
      if (overlayOpenRef.current) queuePausedForPickerRef.current = true;
      addLine("info", `queued: ${trunc(text, 60)}`);
      return;
    }
    void handle(text).catch((e) => addLine("error", e instanceof Error ? e.message : String(e)));
  };
  if (bridgeHolder) bridgeHolder.onSnapshot = () => {
    bridgeHolder.current?.pushPanel({
      type: "snapshot",
      lines: lines.slice(-500).map(({ kind, text }) => ({ kind, text: text.slice(0, 200_000) })),
    });
    if (streamRef.current) bridgeHolder.current?.pushPanel({ type: "stream", text: streamRef.current.slice(-200_000) });
  };

  // Shared remote handlers for /rc (HTTP) and /relay (outbound poll): run one turn (streaming to a
  // remote sink if given), report status, interrupt.
  // Live camera coach (Architecture A - docs/research/live-camera-coach-2026-07-29.md): the phone's
  // /camera page streams sealed snapshots; each one gets ONE short Vietnamese posing cue back, which
  // the phone displays and speaks itself. One frame in flight - a queued frame is a stale pose.
  const coachBusyRef = useRef(false);
  const coachCuesRef = useRef<string[]>([]);
  const coachLastFrameRef = useRef(0); // proves the phone is actually filming (for /coach status)
  const COACH_PROMPT =
    "You are a warm Vietnamese posing coach behind the camera at a friendly photo shoot. Look at this " +
    "frame and reply with EXACTLY ONE short Vietnamese cue (max 16 words) the photographer can say out " +
    "loud right now. Priorities: (1) light/framing problems first (backlit faces, cut-off heads, poles " +
    "behind heads), (2) then group arrangement (spacing, staggered heights), (3) then pose details " +
    "(shoulders, chin slightly down, hands holding something naturally, relaxed smiles). Describe visual " +
    "intent, NEVER criticize bodies. If the frame already looks good, praise briefly and say giu nguyen. " +
    "If no person is visible, guide the framing instead. Output ONLY the cue text, no quotes, no emoji.";
  const handleCoachFrame = (dataUrl: string) => {
    coachLastFrameRef.current = Date.now(); // counted even when dropped: the phone IS filming
    if (coachBusyRef.current) return; // drop-old: the next frame will be fresher than this one
    coachBusyRef.current = true;
    void (async () => {
      try {
        const recent = coachCuesRef.current.slice(-3);
        const prompt = recent.length
          ? `${COACH_PROMPT}\nYou already said (do not repeat, build on them): ${recent.join(" | ")}`
          : COACH_PROMPT;
        // "low" effort: a posing cue is a glance, not a deliberation - and the person is HOLDING a
        // pose while we think. Measured live 2026-07-29: a reasoning-heavy look cost ~21s, which is
        // useless at the scene (target: first cue p50 <= 2s).
        // The AGENT's provider is passed in deliberately: it is already warm (for the ChatGPT route
        // that means a running app-server with a live login), while resolving a fresh provider per
        // frame paid process spawn + login + thread start on every single glance.
        const warm = cfg.vision ? agentRef.current!.currentProvider() : undefined;
        const cue = (await describeImage(cfg, dataUrl, undefined, warm, prompt, "low")).trim().replace(/^["']|["']$/g, "");
        if (!cue) return;
        coachCuesRef.current = [...coachCuesRef.current.slice(-5), cue];
        relayRef.current?.publish({ type: "cue", text: cue.slice(0, 200) }); // non-durable: live only
      } catch { /* no vision model / transient - the next frame retries naturally */ }
      finally { coachBusyRef.current = false; }
    })();
  };

  // The phone asks for Neko's REAL voice at the scene (camera coach): preflight a realtime session
  // whose WebRTC endpoint is the PHONE, then send the answer back over the relay. Audio flows phone
  // <-> OpenAI directly - the terminal never carries it, and it is Neko's voice, not device TTS.
  const remoteVoiceRef = useRef<ChatGptVoiceControl | null>(null);
  const handleVoiceOffer = (sdp: string) => {
    void (async () => {
      try {
        if (remoteVoiceRef.current) { try { await remoteVoiceRef.current.stop("replaced"); } catch { /* stale */ } }
        const session = (voiceFactory ?? ((options: ChatGptVoiceOptions) => new ChatGptVoiceSession(options)))({
          model: /^gpt-/i.test(cfg.model) ? cfg.model : "gpt-5.5",
          transport: "remote",
          tools: agentRef.current!.externalToolSchemas(),
          history: agentRef.current!.providerHistory(),
          executeTool: (call) => agentRef.current!.executeExternalTool(call),
          onEvent: (event) => {
            if (event.type === "state") {
              setVoiceSnapshot(event.snapshot);
              if (event.snapshot.state === "stopped" && remoteVoiceRef.current === session) remoteVoiceRef.current = null;
              return;
            }
            if (event.type === "transcript-delta") {
              setVoiceTranscript((current) => current?.role === event.role
                ? { role: event.role, text: current.text + event.delta }
                : { role: event.role, text: event.delta });
              return;
            }
            const text = event.text.trim();
            setVoiceTranscript(null);
            if (text) {
              const role = event.role === "user" ? "user" : "assistant";
              addLine(role, `(voice · phone) ${text}`);
              agentRef.current!.messages.push({ role, content: text, ...(role === "user" ? { _neko_internal: false } : undefined) });
              queuePersist();
            }
          },
        });
        remoteVoiceRef.current = session;
        voiceRef.current = session; // /voice status, Alt+X stop and the LIVE panel all apply
        await session.start();
        // SAFETY: factory returns the session type this panel was built against.
        const answer = await (session as ChatGptVoiceSession).attachRemoteOffer(sdp);
        relayRef.current?.publish({ type: "voice-answer", sdp: answer });
        addLine("info", "Voice is live on your phone (Neko's own voice) - speak naturally; /voice stop ends it.");
      } catch (error) {
        remoteVoiceRef.current = null;
        const message = error instanceof Error ? error.message : String(error);
        relayRef.current?.publish({ type: "voice-error", message: message.slice(0, 200) });
        addLine("error", `phone voice failed: ${message}`);
      }
    })();
  };

  const makeRemoteHandlers = (): RemoteHandlers => ({
    onFrame: handleCoachFrame,
    onVoiceOffer: handleVoiceOffer,
    run: async (msg, onDelta, onAct) => {
      if (msg === "\u0000neko:cycle-mode") {
        if (taskSessionRef.current) return { reply: "Task mode fixes permission mode for this session." };
        const next = nextMode(modeRef.current);
        modeRef.current = next;
        setMode(next);
        return { reply: `mode: ${next}` };
      }
      const remoteCommand = msg.trim();
      if (/^\/(?:transcript|history)$/.test(remoteCommand)) return { reply: "The relay already shows the live transcript; scroll here to review it." };
      else if (/^\/copy(?:\s|$)/.test(remoteCommand)) return { reply: "Use /copy in the relay browser to copy onto this device." };
      else if (/^\/(?:login|paste|exit|quit|remote-control|rc)(?:\s|$)/.test(remoteCommand)) {
        return { reply: `Run ${remoteCommand.split(/\s+/)[0]} on the computer; it needs that device's terminal, clipboard, or credentials.` };
      }
      // Busy = WAIT for the current turn (the desktop's input queue does), never drop the phone's
      // message. Bounded so a wedged turn eventually answers honestly instead of hanging the client.
      if (!displaySettledRef.current) await displayReadyRef.current;
      const w0 = Date.now();
      while (busyRef.current && Date.now() - w0 < 15 * 60_000) await new Promise((res) => setTimeout(res, 500));
      if (busyRef.current) return { reply: "(neko stayed busy for 15+ minutes - the Stop button interrupts the running turn)" };
      // /relay from the phone would stop the relay and cut the very connection carrying the command.
      if (/^\/relay\b/.test(msg.trim())) return { reply: "(run /relay on the computer - stopping the relay from here would cut this connection)" };
      const t0 = Date.now();
      const tok0 = agentRef.current!.cost.totalTokens;
      const msgs0 = agentRef.current!.messages.length;
      const infoLines: string[] = [];
      remoteSinkRef.current = onDelta ?? null;
      remoteActRef.current = onAct ?? null;
      remoteLineRef.current = (kind, text) => { if (kind === "info" || kind === "error") infoLines.push(text); };
      try {
        await handle(msg);
        // A model turn appends assistant messages -> reply with the newest one. A slash command
        // (/help, /status, ...) only prints info/error lines -> THOSE are its answer; "(no reply)"
        // was the old behavior and read as broken from the phone.
        const grew = agentRef.current!.messages.length > msgs0;
        const last = agentRef.current!.messages.filter((m) => m.role === "assistant").pop()?.content;
        const reply = grew && isText(last) && last ? last : infoLines.join("\n") || (remoteOverlayRef.current ? "Choose an option below." : "(done - no output)");
        return { reply, tokens: agentRef.current!.cost.totalTokens - tok0, ms: Date.now() - t0 };
      } finally {
        remoteSinkRef.current = null;
        remoteActRef.current = null;
        remoteLineRef.current = null;
      }
    },
    status: () => ({
      busy: busyRef.current,
      model: cfg.model,
      messages: agentRef.current!.messages.length,
      title: titleTaskRef.current || "Neko Core",
      cwd: process.cwd(),
      sessionId: sessionIdRef.current,
      version: VERSION,
      provider: cfg.provider,
      profile: cfg.profile ?? undefined,
      effort: cfg.effort || undefined,
      mode: modeRef.current,
      commands: SLASH,
      ui: relayUiRef.current,
      browser: readBrowserBridgeStatus(),
      contextPercent: (() => {
        const cost = agentRef.current!.cost;
        const messages = agentRef.current!.messages;
        const schemas = registryRef.current!.schemas();
        if (estCacheRef.current.len !== messages.length || estCacheRef.current.schemaCount !== schemas.length) {
          estCacheRef.current = { len: messages.length, schemaCount: schemas.length, val: estimateRequestTokens(messages, schemas) };
        }
        const used = effectiveContextTokens(cost.lastPrompt, estCacheRef.current.val);
        return ctxPercent(used, cfg.contextWindow);
      })(),
    }),
    control: (action: RemoteAction) => {
      if (action?.type === "approval") {
        const kind: ApprovalFlash["kind"] = action.decision === "always" ? "always" : action.decision === "deny" ? "no" : "ok";
        return settleApproval(kind, action.id);
      }
      if (action?.type === "overlay") {
        const waiting = remoteOverlayRef.current;
        if (!waiting || waiting.id !== action.id) return false;
        if (action.decision === "cancel") {
          remoteOverlayRef.current = null;
          discardPausedQueue("when the picker was cancelled");
          setOverlay(null);
          if (waiting.overlay.onCancel) waiting.overlay.onCancel();
          else addLine("info", "(cancelled)");
          return true;
        }
        const item = waiting.overlay.items.find((candidate: any) => candidate.id === action.itemId);
        if (!item) return false;
        remoteOverlayRef.current = null;
        waiting.overlay.onSelect(item);
        return true;
      }
      return false;
    },
    interrupt: interruptActiveWork,
  });

  const onSubmit = (value: string) => {
    setInput("");
    // Slash menu open: Enter runs the HIGHLIGHTED / nearest-matching command, not the raw partial
    // the user typed. So "/resu"+Enter runs /resume, and ↓+Enter runs the arrow-selected one -
    // mirroring Tab-completion but also submitting (the behavior Claude Code's slash menu has).
    // Only when it's a bare command token (no space yet) so "/model gpt-4" keeps its argument.
    if (!awaitingKey && value.length >= 2 && value.startsWith("/") && !/\s/.test(value)) {
      const matches = SLASH.filter((c) => c.name.startsWith(value));
      if (matches.length) value = (matches[Math.min(slashSel, SLASH_CAP - 1, matches.length - 1)] ?? matches[0]).name;
    }
    // /login key capture: save it, never echo or store in history, don't run a turn.
    if (awaitingKey) {
      setAwaitingKey(false);
      const key = value.trim();
      if (key) {
        const profile = cfg.profile;
        const result = setApiKey(key);
        cfg.adopt(loadConfig({ profile: profile ?? undefined }));
        agentRef.current?.setProvider(getProvider(cfg));
        addLine("info", `${result}. ${cfg.profiles[profile ?? ""]?.label || profile || cfg.provider} is active; type /model to choose a model.`);
      } else {
        addLine("info", "(login cancelled)");
      }
      return;
    }
    if (value.endsWith("\\")) {
      multilineRef.current += value.slice(0, -1) + "\n";
      setPendingMulti(true);
      return;
    }
    const text = (multilineRef.current + value).trim();
    multilineRef.current = "";
    setPendingMulti(false);
    if (queuePausedForPickerRef.current && !overlayOpenRef.current) {
      if (text === "/queue resume") {
        resumePausedQueue();
      } else if (text === "/queue discard") {
        discardPausedQueue("by request");
      } else if (text) {
        queueRef.current.push(text);
        setQueued(queueRef.current.length);
        addLine("info", `queued: ${trunc(text, 60)} (use /queue resume or /queue discard)`);
      } else {
        addLine("info", "Queued input remains held. Use /queue resume or /queue discard.");
      }
      return;
    }
    if (text === "/queue resume" || text === "/queue discard") { queueActionUnavailable(); return; }
    if (!text) return;
    setExpandedId(null); // a new turn: drop any ctrl+o peek panel
    historyRef.current.push(text);
    historyPos.current = historyRef.current.length;
    if (!displaySettledRef.current || busyRef.current || compactingRef.current || drainingQueuedRef.current || overlayOpenRef.current || taskTransitionRef.current) {
      // Queue input typed while a turn is running OR a compaction is in flight (a turn must not mutate
      // agent.messages while compact() is rewriting it); drained when the current work finishes.
      queueRef.current.push(text);
      setQueued(queueRef.current.length);
      if (overlayOpenRef.current) queuePausedForPickerRef.current = true;
      addLine("info", `queued: ${trunc(text, 60)}`);
      return;
    }
    void handle(text).catch((e) => addLine("error", e instanceof Error ? e.message : String(e)));
  };

  // Horizontal gutter (Claude Code uses paddingLeft={2}): inset the whole UI from the left AND right
  // edges instead of running flush to column 0. <Static> inherits the parent Box's padding, so one
  // wrapper indents both the committed history and the live region. Width-sensitive rendering (markdown
  // tables, dividers, the stream clamp) uses `contentCols` = the padded inner width.
  const gutter = 2;
  const contentCols = Math.max(20, cols - gutter * 2);
  contentColsRef.current = contentCols;
  // Fullscreen: the transcript becomes an app-owned scroll region (flattened rows, windowed to viewH)
  // instead of the append-only <Static>. Sticky-to-bottom auto-follows new output; PgUp/PgDn page and
  // Ctrl+up/down line-scroll (unambiguous keys that never fight typing or history). Hooks run every
  // render regardless of mode (0 rows when inline) to keep hook order stable.
  // Fullscreen transcript = PRE-RENDERED ANSI rows (ansi-cache.ts): each line's rich rendering is paid
  // once off-screen; the viewport pastes cached string rows. Unwarmed lines show a plain fallback row
  // and upgrade in place as the background warmer (newest-first, idle chunks) fills the cache.
  const [warmTick, setWarmTick] = useState(0); // bumped per warm chunk -> rows rebuild with upgrades
  // Computed ALWAYS (cheap: cached rows, else plain fallback - no markdown work), so the band content is
  // READY for the very first fullscreen frame instead of being empty until the next render.
  const ansiProjection = useMemo(
    () => projectRowSources(lines, (line) => getCachedRows(line, contentCols) ?? fallbackRows(line, contentCols)),
    [lines, contentCols, warmTick],
  );
  const ansiRows = ansiProjection.rows;
  const [streamRows, setStreamRows] = useState<string[]>([]);
  const streamRowsRef = useRef<string[]>([]);
  streamRowsRef.current = streamRows;
  const bandRowCount = ansiRows.length + streamRows.length;
  // Row scrolling anchored from the END (dist=0 -> pinned): stays put as the warmer swaps rows above.
  // Glide hops repaint the band DIRECTLY through the differ (sub-ms) - React renders only at gesture
  // edges. The refs keep the hop callback reading current values without restarting the animation.
  const paddedRowsRef = useRef<RowSource>([]);
  const bandActiveRef = useRef(false);
  const rowScroll = useRowScroll(
    bandRowCount,
    viewH,
    // The glide's fast path exists ONLY with the differ (sub-ms band repaints). Without it (Windows
    // default) pass NO hop callback - useRowScroll then scrolls instantly, one render per gesture.
    frameDiffer ? (dist) => { if (bandActiveRef.current) frameDiffer.setBandContent(paddedRowsRef.current, dist, streamRowsRef.current); } : undefined,
    Math.max(4, Math.round(1000 / fps)), // glide hop follows the resolved fps (live-adjustable via /fps)
  );
  const followTailRequested = useRef(false);
  const readingAnchor = useRef<{ projection: typeof ansiProjection; id: number; offset: number; scrolled: boolean } | null>(null);
  useEffect(() => {
    if (seekHistoryStart.current) {
      rowScroll.top();
      if (displayOlderRef.current) void loadOlderDisplay();
      // Stay top-anchored through asynchronous cache reflow until the user navigates elsewhere.
      return;
    }
    let start = Math.max(0, bandRowCount - rowScroll.dist - viewH);
    const previous = readingAnchor.current;
    if (!followTailRequested.current && previous?.scrolled && rowScroll.scrolled && previous.projection !== ansiProjection && promptJumpLineRef.current === null) {
      const moved = ansiProjection.spans.find((span) => span.line.id === previous.id);
      if (moved) {
        const anchored = moved.start + Math.min(previous.offset, Math.max(0, moved.end - moved.start - 1));
        if (start !== anchored) { start = anchored; rowScroll.toRow(start); }
      }
    }
    if (!rowScroll.scrolled) followTailRequested.current = false;
    const span = ansiProjection.spans.find((entry) => entry.start <= start && entry.end > start);
    readingAnchor.current = span ? {projection: ansiProjection, id: span.line.id, offset: start - span.start, scrolled: rowScroll.scrolled} : null;
  }, [ansiProjection, bandRowCount, rowScroll.dist, viewH]);
  useEffect(() => {
    if (fullscreen && rowScroll.scrolled && bandRowCount - rowScroll.dist - viewH < viewH * 2) void loadOlderDisplay();
  }, [fullscreen, rowScroll.dist, bandRowCount, viewH]);
  const promptAnchor = fullscreen && !search
    ? stickyPromptAnchor(ansiProjection.spans, bandRowCount, viewH, rowScroll.dist, PROMPT_ANCHOR_HEIGHT)
    : null;
  const promptAnchorRows = promptAnchor ? PROMPT_ANCHOR_HEIGHT : 0;
  const bandViewH = Math.max(1, viewH - promptAnchorRows);
  // Set this IN THE RENDER BODY, before Ink commits. The sticky header owns row 1 while reading;
  // FrameDiffer must start the transcript band on row 2 or its compose pass overwrites the visible
  // prompt and makes the SGR click target lie. At the live tail there is no header and the band keeps
  // the full screen from row 1. A plain-object write is idempotent and creates no React render loop.
  frameDiffer?.setBand(fullscreen ? { top: 1 + promptAnchorRows, height: bandViewH } : null);
  const promptAnchorText = promptAnchor
    ? trunc(promptAnchor.line.text.split(/\n\s*\n/, 1)[0].replace(/\s+/g, " ").trim(), Math.max(4, contentCols - 4))
    : "";
  const [promptAnchorHover, setPromptAnchorHover] = useState(false);
  const promptJumpLineRef = useRef<number | null>(null);
  const jumpToPrompt = (anchor: NonNullable<typeof promptAnchor>) => {
    promptJumpLineRef.current = anchor.line.id;
    rowScroll.toRow(anchor.start);
  };
  const scrollRows = (delta: number) => { seekHistoryStart.current = false; followTailRequested.current = false; promptJumpLineRef.current = null; rowScroll.by(delta); };
  const scrollTop = () => { seekHistoryStart.current = true; followTailRequested.current = false; readingAnchor.current = null; promptJumpLineRef.current = null; rowScroll.top(); void loadOlderDisplay(); };
  const scrollBottom = () => { seekHistoryStart.current = false; followTailRequested.current = true; readingAnchor.current = null; promptJumpLineRef.current = null; rowScroll.toBottom(); };
  resetHistoryScroll.current = scrollBottom;
  useEffect(() => { if (!promptAnchor) setPromptAnchorHover(false); }, [promptAnchor?.line.id]);
  // A rich-cache upgrade can change row counts below the viewport after a click. Keep the requested
  // PROMPT anchored by semantic line id until the user deliberately scrolls again; a raw row index would
  // silently drift to a different turn while the background warmer is still working.
  useEffect(() => {
    const id = promptJumpLineRef.current;
    if (id == null) return;
    const span = ansiProjection.spans.find((candidate: any) => candidate.line.id === id);
    if (!span) { promptJumpLineRef.current = null; return; }
    const visibleStart = Math.max(0, bandRowCount - rowScroll.dist - viewH);
    if (visibleStart !== span.start) rowScroll.toRow(span.start);
  }, [ansiProjection, bandRowCount, viewH]);
  // Reading mode <-> live mode for the stream pump: scrolled away slows the sync (see maybePump);
  // re-pinning to the bottom pumps at once so the tail is current the moment it is visible again.
  useEffect(() => {
    scrolledAwayRef.current = fullscreen && rowScroll.scrolled;
    if (!scrolledAwayRef.current && streamRef.current) maybePump(true);
  }, [fullscreen, rowScroll.scrolled]);
  // Quantize the line bucket, not the row distance. Rounding distance first can warm a different
  // screen after Home, leaving the actual visible prompts permanently in their plain fallback.
  const scrollCenterBucket = useMemo(() => {
    if (!fullscreen || !rowScroll.scrolled) return -1;
    const start = Math.max(0, bandRowCount - rowScroll.dist - viewH);
    return visibleLineBucket(ansiProjection.spans, start);
  }, [fullscreen, rowScroll.scrolled, rowScroll.dist, ansiProjection, bandRowCount, viewH]);

  useEffect(() => {
    if (fullscreen) warmAnsiCache(lines, contentCols, cfg, () => setWarmTick((t) => t + 1), scrollCenterBucket >= 0 ? scrollCenterBucket * 40 : undefined);
  }, [fullscreen, lines, contentCols, scrollCenterBucket]);
  // Feed the differ the band CONTENT (all rows + scroll distance). Scrolls, appends and warm upgrades
  // repaint through the differ directly - no Ink render involved. Find mode hands the band back to Ink.
  // Rows get the same left gutter the Ink tree gives everything else (the differ paints at column 1;
  // unpadded rows sat flush against the edge). Padded once per rows-change, never per scroll frame.
  const paddedRows = useMemo(() => mapRows(ansiRows, (r) => (r.length ? "  " + r : r)), [ansiRows]);
  paddedRowsRef.current = paddedRows;
  bandActiveRef.current = fullscreen && !search;
  // The STREAMING reply lives IN the band, right under the committed rows - text appears where it will
  // finally sit and flows top-down, matching inline. Rendered as MARKDOWN LIVE (same compact Markdown as
  // inline), so **bold**/##/tables format AS they stream, not raw until commit. Computed in an EFFECT
  // (not during render): renderNodeRows drives the hidden Ink instance, which is a nested render that
  // React forbids inside the parent's render phase (the "nested updates from render" warning). The tail
  // is clamped so per-delta cost is O(viewport). `stream` state is already throttled, so is this.
  useEffect(() => {
    if (!fullscreen || !stream) { if (streamRowsRef.current.length) setStreamRows([]); return; }
    const md = clampToRows(renderTail(stream), Math.max(6, viewH - 2), contentCols);
    // Render on a macrotask, OUTSIDE React's commit/effect phase. renderNodeRows drives a SECOND Ink
    // reconciler (the hidden instance); calling it from inside this effect leaves the main app mid-flush,
    // and Ink defers the hidden root's commit -> its synchronous frame comes back EMPTY (bufLen=0, blank
    // stream). setTimeout(0) runs after the main flush settles (the same trick the cache warmer relies on),
    // so the hidden commit is synchronous and the frame is real. clearTimeout coalesces rapid deltas.
    const id = setTimeout(() => {
      const rows = renderNodeRows(<Box marginTop={1} flexDirection="column"><Markdown text={md} width={contentCols - 2} compact /></Box>, contentCols);
      setStreamRows(rows.map((r: any) => (r.length ? "  " + r : r))); // left gutter, matching the committed rows
    }, 0);
    return () => clearTimeout(id);
  }, [fullscreen, stream, contentCols, viewH]);
  useEffect(() => {
    frameDiffer?.setBandContent(bandActiveRef.current ? paddedRows : null, rowScroll.dist, streamRows);
  }, [fullscreen, search !== null, paddedRows, rowScroll.dist, bandViewH, streamRows]);
  useEffect(() => () => clearAnsiCache(), []); // free on unmount; resize re-keys by width mismatch
  const historySearch = useHistorySearch(lines, contentCols, fullscreen && search !== null);
  const searchLayout = historySearch.layout;
  const flat = useMemo(() => ({slice: (from: number, to: number) => searchLayout.window(from, to - from)}), [searchLayout]);
  const scroll = useScroll(searchLayout.totalRows, viewH);
  useEffect(() => {
    if (searchActiveRef.current && displayOlderRef.current && !historyLoading) void loadOlderDisplay(true);
  }, [search !== null, historyLoading]);
  useEffect(() => {
    if (!searchActiveRef.current) return;
    setSearch((current) => {
      if (!current) return null;
      return {...current, matches: searchLayout.find(current.q.trim()), idx: 0};
    });
  }, [searchLayout]);
  useEffect(() => {
    if (search?.matches.length) scroll.to(search.matches[search.idx], true);
  }, [search?.matches, search?.idx]);
  const liveActivityLines = useMemo(() => lines.filter((line) => line.id >= 0), [lines]);
  // "New messages" pill count: activity appended since the scroll-away moment.
  // Capture baseline on the rising edge DURING render (not useEffect) so the first painted
  // Jump-to-bottom frame never flashes a phantom "N new messages" from a stale/zero baseline.
  {
    const next = scrollAwayBaselineOnEdge(rowScroll.scrolled, liveActivityLines.length, {
      armed: scrollAwayArmedRef.current,
      baseline: scrollAwayLenRef.current,
    });
    scrollAwayArmedRef.current = next.armed;
    scrollAwayLenRef.current = next.baseline;
  }
  const newSince = rowScroll.scrolled ? countNewActivities(liveActivityLines, scrollAwayLenRef.current) : 0;
  // The jump pill's label + screen hit-box (row below the viewport, centered): shared by the hover
  // highlight and the click handler so what LIGHTS UP is exactly what's CLICKABLE.
  const [pillHover, setPillHover] = useState(false);
  const pillShown = fullscreen && rowScroll.scrolled && !search;
  const pillLabel = newSince > 0 ? ` ↓ ${newSince} new message${newSince > 1 ? "s" : ""} · click or ctrl+End ` : ` Jump to bottom (ctrl+End) ↓ `;
  const pillX1 = 2 + Math.max(0, Math.floor((contentCols - pillLabel.length) / 2)) + 1; // 1-based col
  const bandTopRow = promptAnchorRows + 1;
  const bandBottomRow = promptAnchorRows + bandViewH;
  const pillRow = bandBottomRow + 1;
  const pillHit = (x: number, y: number) => pillShown && y === pillRow && x >= pillX1 - 2 && x <= pillX1 + pillLabel.length + 1;
  const inputPrompt = awaitingKey ? "key> " : pendingMulti ? "... " : "> ";
  const inputCols = Math.max(1, contentCols - inputPrompt.length);
  useEffect(() => { if (!pillShown) setPillHover(false); }, [pillShown]);
  const hoverableSurface = Boolean(
    overlay
    || approval
    || pillShown
    || promptAnchor
    || (voiceSnapshot && voiceSnapshot.state !== "stopped" && voiceSnapshot.state !== "error" && !viewer && !search),
  );
  useEffect(() => {
    if (!fullscreen || !isMouseEnabled() || !stdout) return;
    // This post-mount write is intentional even when hoverableSurface is false. The pre-render
    // alt-screen guard enables base tracking for terminals that are already VT-ready; Windows can
    // drop that early DECSET while its console mode is still being established. setMouseHover(false)
    // reasserts the COMPLETE base state (1002 + SGR 1006) after Ink is alive, so wheel/drag work on the
    // first frame. Both branches are complete states, making overlay open/close self-healing too.
    setMouseHover(stdout, hoverableSurface);
    // When dependencies change, the live alt-screen guard proves it is safe to restore base mode. On
    // unmount, cleanup ordering may already have disabled mouse + left the alt screen; never re-enable
    // tracking behind that teardown.
    return () => { if (hoverableSurface && altDisposeRef.current) setMouseHover(stdout, false); };
  }, [fullscreen, hoverableSurface, stdout]);
  const findMatches = (q: string): number[] => searchLayout.find(q.trim());
  const jumpToMatch = (matches: number[], idx: number) => { if (matches.length) scroll.to(matches[idx], true); };

  // Fullscreen scroll + in-viewport find. Search mode owns typing (edit the query); otherwise wheel /
  // PgUp/PgDn / Ctrl+arrows / Home scroll the rich view by LINES, and (ctrl+)End or clicking the pill
  // jumps back to the live tail.
  const ROWS_PER_NOTCH = 3; // one wheel notch = 3 rows: the terminal-native scroll grain
  // A held pointer at either edge must continue selecting even when the OS emits no more motion. The
  // speed ramps gently like a document editor instead of tying scroll distance to mouse-report rate.
  edgeScrollTick.current = () => {
    edgeScrollTimer.current = null;
    const drag = edgeDrag.current;
    const anchor = selAnchor.current;
    if (!drag || !anchor) return;
    const step = Math.min(6, 1 + Math.floor((Date.now() - drag.startedAt) / 700));
    scrollRows(drag.dir * step);
    const focus = { x: drag.x, row: contentRowAt(drag.dir < 0 ? bandTopRow : bandBottomRow) };
    frameDiffer?.setSelection(selFrom(anchor, focus), gutter + contentCols);
    edgeScrollTimer.current = setTimeout(() => edgeScrollTick.current(), 40);
  };
  const startSelectionAutoScroll = (dir: -1 | 1, x: number) => {
    const old = edgeDrag.current;
    edgeDrag.current = old?.dir === dir ? { ...old, x } : { dir, x, startedAt: Date.now() };
    if (!edgeScrollTimer.current) edgeScrollTimer.current = setTimeout(() => edgeScrollTick.current(), 40);
  };
  useInput(
    (input, key) => {
      if (!fullscreen || overlay || viewer || approval) return;
      // Pill hover: any-motion reports (DECSET 1003) carry coordinates - light the pill when the
      // pointer is over it. React bails when the state is unchanged, so motion is cheap. Pure moves
      // are consumed here; clicks/wheels fall through to their handlers below.
      const ptr = parseLastPointer(input);
      if (ptr) {
        const paintedPromptId = frameDiffer ? frameDiffer.promptLineId() : promptAnchor?.line.id;
        const anchorHit = paintedPromptId != null && ptr.y === 1;
        setPromptAnchorHover(anchorHit);
        if (anchorHit && ptr.kind === "press" && ptr.left) {
          const paintedPrompt = ansiProjection.spans.find((span) => span.line.id === paintedPromptId);
          if (paintedPrompt) {
            clearSelection();
            flushInputSelection(null);
            jumpToPrompt(paintedPrompt);
          }
          return;
        }
        // Voice controls use the last PAINTED frame's hit targets, so terminal padding, wrapping,
        // resize, and Windows display scaling cannot desync the visible button from its click.
        const voiceControls = Boolean(voiceSnapshot
          && voiceSnapshot.state !== "stopped"
          && voiceSnapshot.state !== "error"
          && !overlay && !viewer && !approval && !search);
        const voiceZone = voiceControls ? hitIndexAt(ptr.x, ptr.y) : -1;
        const canMute = voiceSnapshot?.state === "live" || voiceSnapshot?.state === "muted";
        const voiceAction = voiceZone < 0
          ? null
          : canMute
            ? (voiceZone === 0 ? "mute" : voiceZone === 1 ? "stop" : null)
            : (voiceZone === 0 ? "stop" : null);
        if (voiceControls && voiceZone >= 0) {
          setVoiceControlHover(voiceAction);
          if (ptr.kind === "press" && ptr.left && voiceAction === "mute") {
            const voice = voiceRef.current;
            if (voice) {
              try { voice.setMuted(!voice.snapshot().muted); }
              catch (error) { addLine("error", error instanceof Error ? error.message : String(error)); }
            }
          } else if (ptr.kind === "press" && ptr.left && voiceAction === "stop") {
            void stopVoice("pointer");
          }
          return; // press/move/release over the panel never moves the prompt caret
        }
        if (ptr.kind === "move") setVoiceControlHover(null);
        setPillHover(pillHit(ptr.x, ptr.y));
        if (!search && ptr.kind === "press" && ptr.left) {
          stopSelectionAutoScroll();
          clearSelection();                                                       // a fresh drag drops any old selection
          flushInputSelection(null);                                              // ...including one over the prompt
          if (pillHit(ptr.x, ptr.y)) return scrollBottom();                       // the pill is a click target
          if (ptr.y > bandBottomRow) {
            // Click in the input area: move the caret to the clicked cell (Claude Code parity).
            // The differ knows the hardware cursor's screen cell; TextInput owns the layout math,
            // so only the (dRow, dCol) delta crosses the boundary. The MAX_INPUT_LINES window
            // keeps stray clicks on the chrome rows from teleporting the caret.
            const cp = frameDiffer?.caretScreenPos();
            if (cp && caretClickRef.current && Math.abs(ptr.y - cp.row) < MAX_INPUT_LINES) {
              // The caret moves to the click, and that same index anchors a drag. Every later delta is
              // measured from the caret's cell, so the caret must not move again until the drag ends.
              const index = caretClickRef.current(ptr.y - cp.row, ptr.x - cp.col);
              inputSelAnchor.current = { index, x: ptr.x, y: ptr.y };
            } else {
              inputSelAnchor.current = null;
            }
            flushInputSelection(null);
            selAnchor.current = null; // a press in the input never starts a TRANSCRIPT selection
            return;
          }
          selAnchor.current = ptr.y >= bandTopRow && ptr.y <= bandBottomRow ? { x: ptr.x, row: contentRowAt(ptr.y) } : null; // begin in the band only
          return;
        }
        if (ptr.kind === "move") {
          const dragging = inputSelAnchor.current;
          if (dragging && ptr.left) {
            stopSelectionAutoScroll();
            if (indexAtRef.current) {
              const focus = indexAtRef.current(ptr.y - dragging.y, ptr.x - dragging.x, dragging.index);
              const from = Math.min(dragging.index, focus);
              const to = Math.max(dragging.index, focus);
              scheduleInputSelection(to > from ? { from, to } : null);
            }
            return;
          }
          if (selAnchor.current && ptr.left) {
            // Start a clock at the edge. Mouse drivers stop sending motion when the pointer is held
            // still, so event-driven scrolling alone can never cross a long document smoothly.
            if (ptr.y <= bandTopRow) startSelectionAutoScroll(-1, ptr.x);
            else if (ptr.y >= bandBottomRow) startSelectionAutoScroll(1, ptr.x);
            else stopSelectionAutoScroll();
            const focus = { x: ptr.x, row: contentRowAt(ptr.y) };
            frameDiffer?.setSelection(selFrom(selAnchor.current, focus), gutter + contentCols); // extend the drag
          }
          return; // a drag OR a bare hover - moves never fall through
        }
        if (ptr.kind === "release") {
          stopSelectionAutoScroll();
          if (inputSelAnchor.current) {
            const anchor = inputSelAnchor.current;
            inputSelAnchor.current = null;
            const focus = indexAtRef.current
              ? indexAtRef.current(ptr.y - anchor.y, ptr.x - anchor.x, anchor.index)
              : anchor.index;
            const from = Math.min(anchor.index, focus), to = Math.max(anchor.index, focus);
            const text = [...promptRef.current].slice(from, to).join("");
            if (text) {
              flushInputSelection({ from, to });
              selectedText.current = text;   // so Ctrl+C copies exactly this, like a transcript selection
              copyBoth(text);
              flashCopyNote(`copied ${text.length} chars to clipboard`);
            } else flushInputSelection(null);
            return;
          }
          const a = selAnchor.current;
          selAnchor.current = null;
          if (a) {
            const sel = selFrom(a, { x: ptr.x, row: contentRowAt(ptr.y) });
            const dragged = sel.r0 !== sel.r1 || sel.c1 > sel.c0; // a bare click is a point, not a selection
            const text = dragged ? selectionText(sel) : "";
            if (text.trim()) {
              frameDiffer?.setSelection(sel, gutter + contentCols);  // KEEP the highlight after release (persists for Ctrl+C)
              selectedText.current = text;      // ...and remember the text so Ctrl+C copies exactly this
              copyBoth(text); flashCopyNote(`copied ${text.length} chars to clipboard`); // also copy right away
            } else frameDiffer?.setSelection(null); // empty drag / click -> no selection
          }
          return;
        }
        // a wheel event falls through to the wheel handler below (the content-anchored selection survives it)
      }
      if (search) {
        const w = parseWheelAll(input); // wheel still scrolls the flat window while finding
        if (w) return w.dir === "up" ? scroll.up(3 * w.count) : scroll.down(3 * w.count);
        // Esc: close find and return to the live rich tail (predictable; row domains differ).
        if (key.escape) { setSearch(null); setFindError(""); scrollBottom(); return; }
        if (key.return || key.downArrow) { // next match
          const idx = search.matches.length ? (search.idx + 1) % search.matches.length : 0;
          jumpToMatch(search.matches, idx); return setSearch({ ...search, idx });
        }
        if (key.upArrow) { // prev match
          const idx = search.matches.length ? (search.idx - 1 + search.matches.length) % search.matches.length : 0;
          jumpToMatch(search.matches, idx); return setSearch({ ...search, idx });
        }
        if (key.pageUp) return scroll.up(Math.max(1, viewH - 1));   // paging still works over the find bar
        if (key.pageDown) return scroll.down(Math.max(1, viewH - 1));
        if (key.backspace || key.delete) {
          setFindError("");
          const q = search.q.slice(0, -1); const matches = findMatches(q); jumpToMatch(matches, 0);
          return setSearch({ q, matches, idx: 0 });
        }
        // Append typed text, but never a control/CSI residue (mouse report bursts, cursor key echoes).
        if (input && !key.ctrl && !key.meta && !input.startsWith("\x1b") && !isEscapeResidue(input)) {
          if (search.q.length + input.length > MAX_TRANSCRIPT_QUERY_CHARS) { setFindError(`Search too long (maximum ${MAX_TRANSCRIPT_QUERY_CHARS} characters)`); return; }
          setFindError("");
          const q = search.q + input; const matches = findMatches(q); jumpToMatch(matches, 0);
          return setSearch({ q, matches, idx: 0 });
        }
        return;
      }
      if (key.ctrl && input === "f") return setSearch({ q: "", matches: [], idx: 0 }); // open find
      const wheel = parseWheelAll(input);
      if (wheel) return scrollRows((wheel.dir === "up" ? -1 : 1) * ROWS_PER_NOTCH * wheel.count); // content-anchored selection follows the scroll
      const page = Math.max(1, viewH - 1); // one viewport of rows, minus a row of overlap for context
      if (key.meta && key.upArrow && promptAnchor) return jumpToPrompt(promptAnchor);
      if (key.pageUp) return scrollRows(-page);
      if (key.pageDown) return scrollRows(page);
      if (key.ctrl && key.upArrow) return scrollRows(-1);
      if (key.ctrl && key.downArrow) return scrollRows(1);
      // Plain Home/End belong to the composer while a draft exists. Ctrl chords always navigate history.
      if (key.home && (key.ctrl || !promptRef.current)) return scrollTop();
      if (key.end && (key.ctrl || !promptRef.current)) return scrollBottom();
    },
    { isActive: fullscreen && !overlay && !viewer && approval === null },
  );
  return (
    // Fullscreen height is rows-1 ON PURPOSE: at >= the full viewport height, Ink treats every frame as
    // "fullscreen" and - on Windows consoles (ink #969: they scroll when the bottom-right cell is
    // written) - falls back to CLEARING THE WHOLE TERMINAL on every render. One spare row keeps us on
    // the incremental path: only changed lines are written, which is the difference between "redraw the
    // entire screen per keystroke" and "rewrite the input line".
    <Box flexDirection="column" paddingLeft={gutter} paddingRight={gutter} height={fullscreen ? Math.max(4, rows - 1) : undefined}>
      {/* Each item is width-capped to contentCols: <Static> renders items at the FULL terminal width by
          default, so with the left gutter a long line would spill past the edge and the terminal would
          hard-wrap it mid-word. An explicit width makes every line wrap at our inset width instead. */}
      {fullscreen ? (
        // App-owned, scrollable transcript (alt-screen). flexGrow fills whatever the live region + input
        // leave; measureElement feeds that height back as viewH. overflow:hidden guards a 1-frame height
        // lag from spilling into the input. A footer strip shows the scroll position + keys.
        <Box flexDirection="column" flexGrow={1} minHeight={0}>
          <Box ref={transcriptBoxRef} flexDirection="column" flexGrow={1} minHeight={0}>
          {/* The navigation row exists only while reading history. Keeping it out of the live tail
              preserves one scarce row for the composer, todo panel, and voice controls. */}
          {promptAnchor ? (
            <Box
              height={PROMPT_ANCHOR_HEIGHT}
              flexShrink={0}
              width={contentCols}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={promptAnchorHover ? "#5a5a5a" : "#3d3d3d"}
            >
              <Text wrap="truncate-end">
                {frameDiffer ? <Text>{promptAnchorMarker(promptAnchor.line.id)}</Text> : null}
                <Text color="cyan">{"> "}</Text>
                <Text color="white">{promptAnchorText}</Text>
              </Text>
            </Box>
          ) : null}
          <Box flexGrow={1} minHeight={0} flexDirection="column" overflow="hidden">
            {search ? (
              // Find mode: flat rows so matches can be highlighted in place + jumped to.
              <ScrollRegion
                rows={flat}
                offset={scroll.offset}
                height={bandViewH}
                width={contentCols}
                highlight={search.q}
                currentRow={search.matches.length ? search.matches[search.idx] : undefined}
              />
            ) : frameDiffer ? (
              // Compose-at-the-write-layer: Ink renders the band BLANK (zero squash/wrap/measure/output
              // cost for the viewport on every keystroke - the typing path costs the same as inline);
              // the differ splices the real rows into each frame and repaints scrolls itself.
              <Box height={bandViewH} width={contentCols} />
            ) : (
              // No differ (NEKO_INCR=0 / tests): render the viewport in-tree as before.
              <RichView rows={streamRows.length ? new CombinedRows([ansiRows, streamRows]) : ansiRows} dist={rowScroll.dist} viewH={bandViewH} width={contentCols} />
            )}
          </Box>
          </Box>
          {pillShown ? (
            // Claude-style jump pill: clickable, with a REAL hover state (any-motion tracking) - the
            // highlight lights exactly the hit-box the click handler uses, so what glows is what works.
            <Box justifyContent="center">
              <Text
                backgroundColor={pillHover ? "#4d9fff" : "#3d3d3d"}
                color={pillHover ? "black" : "white"}
                bold={pillHover}
              >
                {pillLabel}
              </Text>
            </Box>
          ) : null}
        </Box>
      ) : (
        <Static key={resizeKey} items={lines}>{(line) => <Box key={line.id} width={contentCols}><TranscriptLine line={line} cfg={cfg} cols={contentCols} /></Box>}</Static>
      )}

      {/* Ctrl+O peek: the most-recent collapsed tool result shown in full in the live region (not
          re-appended to <Static>), so a second Ctrl+O collapses it cleanly instead of duplicating. */}
      {(() => {
        const l = expandedId != null ? lines.find((x) => x.id === expandedId) : undefined;
        if (!l) return null;
        const all = toolResultDisplayLines(l.text);
        const CAP = 40;
        return (
          <Box flexDirection="column" marginTop={1}>
            <TranscriptLine line={{ id: l.id, kind: "tool_result_full", text: all.slice(0, CAP).join("\n") }} cfg={cfg} cols={contentCols} />
            <Text dimColor>{`     ${all.length > CAP ? `+${all.length - CAP} more lines - ` : ""}ctrl+o for older / collapse`}</Text>
          </Box>
        );
      })()}

      {/* Same margins as the committed assistant line (transcript.tsx) so the text doesn't jump a row
          when streaming finishes and flushStream moves it into <Static>. */}
      {stream && !fullscreen ? ( // fullscreen streams INSIDE the band (top-down, in place) - no chrome preview
        <Box flexDirection="column" marginTop={1} marginBottom={1}>
          {/* Clamp the live preview to the viewport height (compact = no extra blank-line rhythm, so the
              height is predictable) — otherwise a long streamed reply grows past the terminal and Ink
              redraws from the top each frame. The full reply commits to <Static> when the stream ends.
              In fullscreen, clamp much harder (~10 rows): the preview sits BELOW the transcript viewport
              and steals its flexGrow space, so an unclamped preview would collapse the viewport and make
              the whole screen bounce while a long reply streams. */}
          <Markdown text={clampToRows(renderTail(stream), fullscreen ? Math.min(10, Math.max(6, rows - 12)) : Math.max(6, rows - 12), contentCols)} width={contentCols} compact />
        </Box>
      ) : null}

      {busy && !approval && !stream && reasoning.trim() ? ( // hide stale thinking once the answer streams (frees viewport)
        <Box flexDirection="column" marginTop={1}>
          {reasoning.trim().split("\n").slice(-6).map((l, i) => (
            <Text key={i} color="gray" italic>{"  " + (l.length > contentCols - 4 ? l.slice(0, contentCols - 5) + "…" : l)}</Text>
          ))}
        </Box>
      ) : null}

      {inflight.length ? (
        <Box flexDirection="column" marginTop={1}>
          {inflight.map((t) => <RunningLine key={t.key} text={t.text} />)}
        </Box>
      ) : null}

      {compacting ? (
        <Box marginTop={1}>
          <CompactingLine start={compacting.start} />
        </Box>
      ) : busy && !approval ? (
        <Box marginTop={1} flexDirection="column">
          <ThinkingLine
            verb={todos.find((t) => t.status === "in_progress")?.content ?? verbRef.current}
            elapsed={elapsed}
            // Both re-read every 80ms frame so the meters count up live.
            // liveIn: cumulative input billed this turn — grows each step as history is re-sent.
            liveIn={() => {
              if (liveUsageRef.current) return {
                value: Math.max(0, (liveUsageRef.current.prompt_tokens ?? 0) - turnInStartRef.current),
                approximate: false,
              };
              const booked = Math.max(0, agentRef.current!.cost.promptTokens - turnInStartRef.current);
              return { value: Math.max(booked, turnInputEstimateRef.current), approximate: true };
            }}
              // Authoritative usage covers every character through its snapshot. Add only later streamed
              // characters, which stay monotonic even when a provider-managed tool flushes visible buffers.
              liveOut={() => {
                const booked = Math.max(0, agentRef.current!.cost.completionTokens - turnOutStartRef.current);
                if (liveUsageRef.current) {
                  const reported = Math.max(0, (liveUsageRef.current.completion_tokens ?? 0) - turnOutStartRef.current);
                  const postSnapshot = Math.ceil(Math.max(
                    0,
                    turnGeneratedCharsRef.current - usageSnapshotCharsRef.current,
                  ) / 4);
                  return { value: reported + postSnapshot, approximate: postSnapshot > 0 };
                }
                const estimated = booked + Math.ceil(
                  (streamRef.current.length + reasoningRef.current.length + toolStreamRef.current.length) / 4,
                );
                return { value: estimated, approximate: true };
              }}
            step={step}
            queued={queued}
            effort={cfg.effort}
          />
          {registryRef.current?.bashRunning() ? <Text dimColor>{"  (ctrl+b to run in background)"}</Text> : null}
        </Box>
      ) : null}

      {voiceSnapshot && voiceSnapshot.state !== "stopped" && voiceSnapshot.state !== "error" ? (
        <Box
          flexDirection="column"
          marginTop={1}
          borderStyle="round"
          borderColor={voiceSnapshot.state === "muted" ? "yellow" : voiceSnapshot.state === "live" ? "green" : "cyan"}
          paddingX={1}
        >
          <Text>
            <Text color={voiceSnapshot.state === "muted" ? "yellow" : voiceSnapshot.state === "live" ? "green" : "cyan"} bold>
              {voiceSnapshot.state === "live" || voiceSnapshot.state === "muted" ? "● LIVE" : "VOICE"}
            </Text>
            <Text dimColor>{"  ·  "}</Text>
            <Text>{voiceSnapshot.state === "muted"
              ? "muted"
              : voiceSnapshot.state === "waiting"
                ? "microphone off - press Start voice in the browser"
                : voiceSnapshot.state}</Text>
            {voiceSnapshot.protocol ? <Text color="cyan">{`  ·  ${voiceSnapshot.protocol.toUpperCase()}`}</Text> : null}
            {voiceSnapshot.transport ? <Text dimColor>{`  ·  ${voiceSnapshot.transport}`}</Text> : null}
            {voiceSnapshot.startedAt ? <Text dimColor>{`  ·  ${fmtDuration(Math.floor((voiceNow - voiceSnapshot.startedAt) / 1000))}`}</Text> : null}
          </Text>
          {voiceTranscript?.text ? (
            // WHO is talking, unmistakably: the speaker tag is bold + colored (user cyan, Neko green),
            // the words stream in italic gray beside it.
            <Text>
              <Text bold color={voiceTranscript.role === "user" ? "cyan" : "green"}>{voiceTranscript.role === "user" ? "You  " : "Neko "}</Text>
              <Text color="gray" italic>{trunc(voiceTranscript.text, Math.max(20, contentCols - 12))}</Text>
            </Text>
          ) : (
            // No live words: say what Neko is DOING instead of leaving a blank row - working (a tool
            // turn is running), listening, or muted. The panel always answers "what is happening?".
            <Text dimColor italic>{voiceSnapshot.state === "muted"
              ? "muted - Neko cannot hear you"
              : busy
                ? "working on your request ... (speak to interrupt)"
                : voiceSnapshot.state === "live" ? "listening ..." : ""}</Text>
          )}
          <Box>
            {voiceSnapshot.state === "live" || voiceSnapshot.state === "muted" ? (
              <>
                <Text
                  inverse={voiceControlHover === "mute"}
                  color={voiceControlHover === "mute" ? "black" : "cyan"}
                  backgroundColor={voiceControlHover === "mute" ? "cyan" : undefined}
                  bold
                >
                  {(fullscreen && !overlay && !viewer && !approval && !search ? HIT_SENTINEL : "")}{`[ ${voiceSnapshot.muted ? "Unmute" : "Mute"} ]   `}
                </Text>
              </>
            ) : null}
            <Text
              inverse={voiceControlHover === "stop"}
              color={voiceControlHover === "stop" ? "white" : "red"}
              backgroundColor={voiceControlHover === "stop" ? "red" : undefined}
              bold
            >
              {(fullscreen && !overlay && !viewer && !approval && !search ? HIT_SENTINEL : "")}{"[ Stop ] "}
            </Text>
            {fullscreen && !overlay && !viewer && !approval && !search ? <Text>{HIT_SENTINEL}</Text> : null}
          </Box>
          <Text dimColor>{contentCols < 72
            ? "speak to interrupt  ·  /voice for controls"
            : "speak naturally to interrupt  ·  click, Alt+M mute, Alt+X stop"}</Text>
        </Box>
      ) : null}

      {queueHoldNotice && !overlay && !viewer ? <Text color="yellow">{queueHoldNotice}</Text> : null}
      {historyLoading ? <Text dimColor>Loading earlier history…</Text> : null}
      {viewer ? (
        <TranscriptViewer lines={viewer} cols={contentCols} rows={rows}
          title={feedbackPreviewCloseRef.current ? "Feedback attachment" : undefined}
          unabridged={Boolean(feedbackPreviewCloseRef.current)} onClose={() => {
          setViewer(null);
          const after = feedbackPreviewCloseRef.current;
          feedbackPreviewCloseRef.current = null;
          after?.();
        }} />
      ) : overlay ? (
        overlay.textInput ? <TextPrompt key={overlay.title} title={overlay.title} description={overlay.description}
          options={overlay.textInput} cols={contentCols} onCancel={() => { discardPausedQueue("when the picker was cancelled"); setOverlay(null); overlay.onCancel?.(); }} /> : <SelectList
          key={overlay.title}
          title={overlay.title}
          description={overlay.description}
          items={overlay.items}
          cols={contentCols}
          search={overlay.search}
          showCount={overlay.showCount}
          onSelect={overlay.onSelect}
          onCtrlA={overlay.onCtrlA}
          ctrlAHint={overlay.ctrlAHint}
          onRename={overlay.onRename}
          getPreview={overlay.getPreview}
          onCancel={() => {
            discardPausedQueue("when the picker was cancelled");
            setOverlay(null);
            if (overlay.onCancel) overlay.onCancel();
            else addLine("info", "(cancelled)");
          }}
        />
        ) : approval ? (
          <ApprovalBox approval={approval} flash={approvalFlash} width={contentCols} hover={approvalHover} hint={approvalHint} />
      ) : fullscreen && search ? (
        <Box flexDirection="column" flexShrink={0}>
          <Text dimColor>{"─".repeat(Math.max(10, contentCols))}</Text>
          <Text>
            <Text color="#4d9fff">{" find: "}</Text>
            <Text>{search.q}</Text><Text inverse> </Text>
            <Text dimColor>
              {"  "}
              {findError || historySearch.error || (historyLoading || historySearch.loading ? "searching history…" : search.q.trim()
                ? (search.matches.length ? `${search.idx + 1}/${search.matches.length}` : "no matches")
                : "")}
              {"  · enter/↑↓ next/prev · esc exit"}
            </Text>
          </Text>
          <Text dimColor>{"─".repeat(Math.max(10, contentCols))}</Text>
        </Box>
      ) : (
        // Input chrome remains fixed while the transcript yields rows to overlays.
        <Box flexDirection="column" flexShrink={0}>
          {/* Reserve one row so ephemeral status never shifts the transcript. */}
          <Box justifyContent="space-between">
            <Text> </Text>
            <Text color="green">{copyNote ? copyNote + " " : " "}</Text>
          </Box>
          <Text dimColor>{"─".repeat(Math.max(10, contentCols))}</Text>
            <Box>
              <Text color={busy ? "gray" : awaitingKey ? "yellow" : "cyan"}>{inputPrompt}</Text>
              <Box flexDirection="column" width={inputCols}>
                <TextInput
                  value={input}
                  onChange={setInput}
                  onSubmit={onSubmit}
                  onHistoryUp={!busy ? () => {
                    const h = historyRef.current;
                    if (historyPos.current > 0) {
                      historyPos.current -= 1;
                      setInput(h[historyPos.current]);
                    }
                  } : undefined}
                  onHistoryDown={!busy ? () => {
                    const h = historyRef.current;
                    if (historyPos.current < h.length - 1) {
                      historyPos.current += 1;
                      setInput(h[historyPos.current]);
                    } else {
                      historyPos.current = h.length;
                      setInput("");
                    }
                  } : undefined}
                  verticalNavigation={!(slashOpen && slashMatches.length)}
                  mask={awaitingKey}
                  width={inputCols}
                  pastedContents={pastedContentsRef.current}
                  nextPasteId={nextPasteIdRef}
                  onCommitPastes={commitPastes}
                  onPasteImage={pasteImage}
                  registerCaretClick={(fn) => { caretClickRef.current = fn; }}
                  registerIndexAt={(fn) => { indexAtRef.current = fn; }}
                  selection={inputSel}
                  caretGlyph={cfg.caretGlyph}
                  placeholder={awaitingKey ? "paste API key" : busy ? "type to queue while it works..." : started ? "" : 'Try: "explain src/agent.ts"   or   /help'}
                />
              </Box>
            </Box>
          <Text dimColor>{"─".repeat(Math.max(10, contentCols))}</Text>
          {slashMatches.length ? (
            <Box flexDirection="column" paddingLeft={2} width={contentCols}>
              {slashMatches.slice(0, SLASH_CAP).map((c, i) => (
                <Text key={c.name} color={i === slashSel ? "cyan" : "gray"} wrap="truncate-end">
                  {i === slashSel ? "> " : "  "}{c.name}  <Text dimColor>{c.desc}</Text>
                </Text>
              ))}
              <Text dimColor wrap="truncate-end">
                {"  up/down to select, tab to complete"}
                {slashMatches.length > SLASH_CAP ? `   (+${slashMatches.length - SLASH_CAP} more, keep typing)` : ""}
              </Text>
            </Box>
          ) : (
            <Box justifyContent="space-between">
              {/* truncate, never wrap: on a narrow terminal a wrapped footer grows the chrome a row
                  (image #79 - Claude Code truncates) and every chrome-height change churns the band
                  geometry, the ConPTY ghost's habitat. */}
              <Text wrap="truncate-end">
                <Text color={yolo && mode === "auto" ? "magenta" : MODE_COLOR[mode]}>{chromeModeChip()}{yolo && mode === "auto" ? "yolo" : mode}</Text>
                <Text dimColor> · shift+tab to cycle</Text>
                {rcOn ? <Text color="magenta"> · /rc active</Text> : null}
              </Text>
              {(() => {
                const cost = agentRef.current!.cost;
                // Before the first API call of a session (e.g. right after /resume), lastPrompt is 0 -
                // but the context ISN'T empty. Estimate from the loaded messages so a resumed session
                // shows its real ~N% immediately instead of a misleading 0% that jumps on the next turn.
                // Cached by message count: this renders on EVERY stream delta, and walking a multi-MB
                // resumed transcript each time measurably dragged the first turn of a long session.
                const msgs = agentRef.current!.messages;
                const schemas = registryRef.current!.schemas();
                if (estCacheRef.current.len !== msgs.length || estCacheRef.current.schemaCount !== schemas.length) {
                  estCacheRef.current = { len: msgs.length, schemaCount: schemas.length, val: estimateRequestTokens(msgs, schemas) };
                }
                // Prefer the larger of provider last-prompt and local estimate. A small/wrong
                // lastPrompt (compat endpoints) used to pin the footer at 0% against a 1M window
                // even while /cost showed real cumulative usage.
                const used = effectiveContextTokens(cost.lastPrompt, estCacheRef.current.val);
                const pct = ctxPercent(used, cfg.contextWindow);
                const ctxColor = pct >= 85 ? "red" : pct >= 60 ? "yellow" : "#9a9a9a";
                return (
                  <Text color="#9a9a9a" wrap="truncate-end">
                    {(cfg.model || "no model").split("/").pop()} · <Text color={ctxColor}>{pct}% ctx</Text>
                  </Text>
                );
              })()}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

export async function runChat(opts: { profile?: string; yolo: boolean; resume?: boolean; resumeId?: string; contextMemory?: boolean }) {
  // Clear stale mouse tracking before the first await so escape reports cannot pollute startup input.
  // SAFETY: bridge to an untyped JS/DOM API surface; use is guarded by the surrounding checks.
  if ((process.stdout as any).isTTY) process.stdout.write(DISABLE_MOUSE);
  if (!process.stdin.isTTY) {
    console.error('neko needs an interactive terminal (TTY) for the session. Use `neko run "<task>"` for one-shot.');
    return;
  }
  ensureNekoHome();
  const resumed = opts.resumeId ? loadSession(opts.resumeId) : opts.resume ? latestSession(process.cwd()) : null;
  if (opts.resumeId && !resumed) console.error(`neko: no session '${opts.resumeId}' - starting fresh.`);
  const id = resumed?.id ?? newSessionId();
  const cfg = loadConfig({ profile: opts.profile });
  const completionAlert = cfg.completionSound ? await prepareCompletionAlert() : undefined;
  const hub = await buildMcpHub(cfg.mcpServers, { allow: cfg.mcpAllow, deny: cfg.mcpDeny }, cfg.mcpLazy, cfg.childSecretEnvNames);
  const showBrowserHint = !readBrowserCapability() && !loadPrefs().browserHintSeen;
  if (showBrowserHint) savePrefs({ browserHintSeen: true });
  let browserBridge = startManagedBrowserBridge({ extensionIds: cfg.browserExtensionIds });
  // The holder keeps ChatApp callbacks stable while setup replaces the browser bridge.
  const bridgeHolder: any = { current: browserBridge, onPrompt: null, onSnapshot: null };
  const wireBridge = (b: BrowserBridge | null) => {
    bridgeHolder.current = b;
    b?.onPanelPrompt((p) => bridgeHolder.onPrompt?.(p));
    b?.onPanelSnapshot(() => bridgeHolder.onSnapshot?.());
  };
  wireBridge(browserBridge);
  const setupBrowser = async (): Promise<string> => {
    const capability = ensureBrowserCapability(false);
    if (!browserBridge) {
      browserBridge = startManagedBrowserBridge({ capability, extensionIds: cfg.browserExtensionIds });
      wireBridge(browserBridge);
    }
    const setup = await openBrowserExtensionSetup({ storeId: cfg.browserExtensionStoreId });
    const pathOnClipboard = setup.mode === "unpacked" && !!setup.path && copyToClipboard(setup.path);
    return browserExtensionSetupMessage(setup, { pathOnClipboard, profilePicker: chromeHasMultipleProfiles() });
  };
  // Arm raw input before announcing startup. On macOS the canonical-to-raw transition can
  // discard a partial line typed between the title and Ink's input effect. Do not drain stdin:
  // queued bytes stay available for Ink's normal reader. Restore even if rendering throws.
  const previousRawMode = process.stdin.isRaw;
  const restoreRawMode = () => { try { process.stdin.setRawMode(previousRawMode ?? false); } catch { /* terminal may be gone */ } };
  const onProcessExit = () => {
    restoreRawMode();
    disposeClipboardImageReader();
    try { emergencyRestore(); } catch { /* nothing left to protect */ }
  };
  process.once("exit", onProcessExit);
  process.stdin.setRawMode(true);
  saveTitle();
  // Pre-render and mounted title writes cover terminals that enable VT at different times.
  setTerminalTitle(brandTitle(resumed?.title || "Neko Core"));
  // Never consume stdin to probe terminal capabilities before Ink owns input: users can already
  // be typing, and the probe discards those bytes. Unknown terminals use unsynchronized output;
  // known support and the explicit NEKO_SYNC override still select synchronized rendering.
  const syncSupported = syncOutputDecision() === "yes";
  const clearHolder = { fn: () => {} };
  // The stdout differ minimizes Ink frames; its periodic absolute repaint bounds ConPTY displacement.
  const differ = process.env.NEKO_INCR === "0" ? undefined : new FrameDiffer();
  // Enter the alternate screen before Ink's first paint or the switch erases a frame Ink considers live.
  const startFullscreen = cfg.fullscreen && canFullscreen(process.stdout);
  if (startFullscreen) {
    // Prime the welcome row because it has no plain fallback before the asynchronous cache warms.
    const welcome: Line = { id: 0, kind: "welcome", text: "" };
    const contentCols = Math.max(20, (process.stdout.columns ?? 80) - 4);
    primeAnsiCache(welcome, contentCols, cfg);
    if (differ) {
      const rows = getCachedRows(welcome, contentCols) ?? fallbackRows(welcome);
      differ.setBand({ top: 1, height: Math.max(3, (process.stdout.rows ?? 24) - 8) });
      differ.setBandContent(mapRows(rows, (row) => row.length ? `  ${row}` : row), 0);
    }
  }
  const preAltDispose = startFullscreen ? installAltScreenGuard(process.stdout, { mouse: isMouseEnabled() }) : null;
  const taskLifecycle: ChatTaskLifecycle = {
    activeSessionId: null, shutdown: async () => {},
  };
  const app = render(
    <ChatApp contextMemory={opts.contextMemory} profile={opts.profile} yolo={opts.yolo} resume={opts.resume} resumedSession={resumed} sessionId={id} mcpHub={hub} clearScreen={() => clearHolder.fn()} frameDiffer={differ} preAltDispose={preAltDispose} browserHint={showBrowserHint} setupBrowser={setupBrowser} completionAlert={completionAlert} bridgeHolder={bridgeHolder} taskLifecycle={taskLifecycle} />,
    {
      exitOnCtrlC: false,
      // Explicit: Ink otherwise consults is-in-ci and DISABLES interactive rendering (stops writing
      // frames) whenever a CI-ish env var is set - even on a real TTY. runChat already requires a TTY,
      // so a user whose shell exports CI=true still gets the full UI instead of a frozen screen.
      interactive: true,
      stdout: wrapStdoutForSync(process.stdout, { supported: syncSupported, differ }),
      maxFps: resolveUiFps(cfg.uiFpsConfig).fps,
    },
  );
  warmClipboardImageReader();
  clearHolder.fn = () => app.clear();
  try {
    await app.waitUntilExit();
  } finally {
    // Let the deferred React unmount disposer run after Ink's final erase writes. Without this one
    // turn, the primary shell can be restored first and then overwritten by Ink's trailing cleanup.
    await new Promise<void>((resolveDone) => setTimeout(resolveDone, 0));
    let taskShutdownError: unknown;
    try { await taskLifecycle.shutdown(); }
    catch (error) { taskShutdownError = error; }
    differ?.dispose();
    disposeClipboardImageReader();
    emergencyRestore();
    browserBridge?.close();
    await hub.close();
    restoreRawMode();
    // The last-resort hook must not run AFTER this handoff text: another LEAVE_ALT can restore the
    // primary cursor over text we just printed. CRLF also anchors output at column zero on Windows.
    process.off("exit", onProcessExit);
    // bin/neko.ts intentionally owns the final process exit code. Wait until the handoff bytes have
    // reached the terminal before returning to it; an immediate process.exit can otherwise discard a
    // queued TTY write on the fallback renderer even though the alternate screen was restored correctly.
    const handoff = taskShutdownError
      ? `Task session ${taskLifecycle.activeSessionId ?? "(unknown)"} was not safely closed. Resume is blocked until the checkpoint/lock error is resolved: ${terminalSafeText(taskShutdownError instanceof Error ? taskShutdownError.message : String(taskShutdownError), { maxChars: 400, ascii: true })}`
      : taskLifecycle.activeSessionId
        ? `Resume this task session with:\r\n  neko chat${opts.contextMemory || taskSessionContextMode(cfg) === "structured" ? " --context-memory" : ""}\r\n  /task resume ${taskLifecycle.activeSessionId}`
        : `Resume this session with:\r\n  neko --resume ${id}`;
    await new Promise<void>((resolveWrite) => {
      process.stdout.write(`\r\n\r\n${handoff}\r\n`, "utf8", () => resolveWrite());
    });
    if (taskShutdownError) throw taskShutdownError;
  }
}
