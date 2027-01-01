/**
 * Public Bun/TypeScript library surface for Neko Core.
 *
 * Keep this entrypoint intentionally small: hosts provide adapters through the
 * core ports, while CLI, UI, configuration, credentials, and provider adapters
 * remain private implementation details.
 */
export { Agent } from "./core/agent.ts";
export type {
  AgentCompletionStatus,
  AgentOptions,
  EventHook,
  ImageAttachment,
  NumberedImageAttachment,
} from "./core/agent.ts";

export { CostTracker } from "./core/cost.ts";
export type { Usage } from "./core/cost.ts";

export type {
  CompleteOptions,
  ComputerToolPort,
  DeltaHook,
  McpTools,
  Provider,
  ProviderResponse,
  ToolCall,
  WebPort,
} from "./core/ports.ts";

export { ToolRegistry, autoApprove, denyAll } from "./core/tool-runtime.ts";
export type { ApprovalGate } from "./core/tool-runtime.ts";
export type { PermissionMode } from "./core/permissions.ts";

export {
  GATED,
  SAFE,
  TOOL_SPECS,
  describeToolCall,
  listTools,
  toolSchemas,
} from "./core/tools.ts";
export type { ToolSpec } from "./core/tools.ts";

export {
  MutatingScriptTracker,
  isBlockedOrDeniedObservation,
  isIrreversibleExternalMutation,
  shouldAbortBatchCall,
  splitShellSegmentsQuoteAware,
} from "./core/pre-commit-guard.ts";

export {
  canonicalEffectHash,
  classifyHttpMutationOutcome,
  classifySmtpRefusalOutcome,
  validateConfirmEntityLinkage,
} from "./core/effect-journal.ts";
export type {
  ClassifiedMutationOutcome,
  ConfirmEndpoint,
  EffectJournalPort,
  EffectRecord,
  EffectReservation,
  EffectState,
  HttpMutationOutcomeInput,
  SmtpOutcome,
  TerminalEffectState,
} from "./core/effect-journal.ts";

export {
  DualLayerPacer,
  MAX_RETRY_AFTER_MS,
  jitterDelayMs,
  parseRetryAfterMs,
  sharedProviderPacer,
} from "./core/provider-pacer.ts";
export type {
  AcquirePacerOptions,
  DualLayerPacerOptions,
  PacerLease,
} from "./core/provider-pacer.ts";

export {
  containsConfiguredSecret,
  inferCsvDelimiter,
  parseCsvRows,
  projectCompactToolObservation,
} from "./core/evidence-index.ts";
export type {
  EvidenceEntry,
  EvidenceHit,
  EvidenceStorePort,
  ParsedCsv,
} from "./core/evidence-index.ts";

export {
  VisualCycleTracker,
  extractVisualFrameDigest,
} from "./core/visual-cycle.ts";
export type { VisualCycleSignal, VisualLoopKind } from "./core/visual-cycle.ts";

export {
  LiveLineParser,
  buildLiveSystemPrompt,
  describeLiveCommand,
  isDesktopMutatingLiveCommand,
  isGuideLiveCommand,
  isPhysicalLiveCommand,
  parseLiveLine,
} from "./core/live-dsl.ts";
export type {
  LiveCommand,
  LiveMode,
  LiveParseSummary,
  LivePromptOptions,
  LiveScrollDirection,
  LiveTargetRef,
  ParsedLiveLine,
} from "./core/live-dsl.ts";

export {
  decideLiveAction,
  liveApprovalFingerprint,
} from "./core/live-safety.ts";
export type {
  LiveDecision,
  LiveRiskCategory,
  LiveSafetyContext,
} from "./core/live-safety.ts";

export {
  resolveInstant,
} from "./core/live-instant.ts";
export type {
  InstantResult,
  RepeatableNavigation,
} from "./core/live-instant.ts";

export {
  assessReadback,
  stableElementKey,
} from "./core/live-readback.ts";
export type {
  LiveReadback,
  ReadbackEvidence,
  ReadbackVerdict,
} from "./core/live-readback.ts";

export {
  DEFAULT_DUAL_ROUTE_CONFIG,
  acceptSlowShortPlan,
  canonicalLiveActionKey,
  computeStepsSinceProgress,
  countTrailingRepeatedAction,
  createEpisodeEvent,
  decidePreTurnRoute,
  detectActionOscillation,
  formatCompactEpisodeHistory,
  formatVisiblePlanSegment,
  hasDistinctSlowEffort,
  resolveLiveEffortPair,
  resolveVisiblePlan,
  sanitizeLiveSingleLine,
  shouldVerifyFastFinish,
} from "./core/live-dual-route.ts";
export type {
  DualRouteConfig,
  DualRouteDecision,
  LiveEffortPair,
  LiveEpisodeEvent,
  LiveEscalationReason,
  LiveRouteKind,
  LiveShortPlan,
  PreTurnRouteInput,
  VerifyFinishDecision,
  VerifyFinishInput,
  VisibleShortPlan,
} from "./core/live-dual-route.ts";

export {
  LiveSessionEngine,
  formatLiveObservationPrompt,
} from "./core/live-session.ts";
export type {
  LiveSessionOptions,
  LiveTurnOutcome,
} from "./core/live-session.ts";

export type {
  LiveApprovalRequest,
  LiveCapturePort,
  LiveCompanionPort,
  LiveElementRef,
  LiveExecutionResult,
  LiveExecutorPort,
  LiveGuideAnnotation,
  LiveObservation,
  LiveRect,
  LiveSessionState,
  LiveStepTiming,
  LiveWindowIdentity,
} from "./core/live-ports.ts";
