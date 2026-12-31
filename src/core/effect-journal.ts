/**
 * Atomic 3-state transactional outbound effect journal domain model.
 * Prevents duplicate external mutations (HTTP/webhooks/SMTP/MCP) across retries, ambiguous redirects,
 * and cross-entity two-step confirmations. Pure core module (zero adapter imports).
 */
import { createHash } from "node:crypto";
import { isJsonArray, isJsonNumber, isJsonObject, isText, type JsonValue } from "../shared/wire.ts";

export type EffectState = "in_flight" | "acknowledged" | "unknown" | "rejected";
export type TerminalEffectState = "acknowledged" | "unknown" | "rejected";

export interface EffectRecord {
  readonly channel: string;
  readonly method: string;
  readonly target: string;
  readonly intentHash: string;
  readonly state: EffectState;
  readonly status: number;
  readonly summary: string;
  readonly updatedAt: number;
}

export type EffectReservation =
  | { readonly decision: "reserved" }
  | { readonly decision: "already_acknowledged"; readonly existing: EffectRecord }
  | { readonly decision: "needs_reconciliation"; readonly existing: EffectRecord };

export interface EffectJournalPort {
  reserve(channel: string, method: string, target: string, intentHash: string): EffectReservation;
  finalize(
    channel: string,
    method: string,
    target: string,
    intentHash: string,
    state: TerminalEffectState,
    status: number,
    summary: string,
  ): void;
  recentUnresolved(limit?: number): EffectRecord[];
  close?(): void;
}

const VOLATILE_FORM_KEYS = new Set([
  "csrf",
  "csrf_token",
  "csrftoken",
  "csrfmiddlewaretoken",
  "_csrf",
  "_token",
  "authenticity_token",
  "__requestverificationtoken",
  "nonce",
  "_nonce",
]);

function normalizeJsonCanonical(value: JsonValue): JsonValue {
  if (isJsonArray(value)) return value.map((item) => normalizeJsonCanonical(item));
  if (isJsonObject(value)) {
    const sorted: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value).sort()) {
      if (VOLATILE_FORM_KEYS.has(key.toLowerCase())) continue;
      sorted[key] = normalizeJsonCanonical(value[key]!);
    }
    return sorted;
  }
  return value;
}

function isStringPairArray(
  payload: JsonValue | ReadonlyArray<readonly [string, string]>,
): payload is ReadonlyArray<readonly [string, string]> {
  return Array.isArray(payload) && payload.every((entry) =>
    Array.isArray(entry) && entry.length === 2 && isText(entry[0]) && isText(entry[1]),
  );
}

/** Deterministic SHA-256 intent digest that strips dynamic CSRF/nonce fields and preserves repeated field pair order. */
export function canonicalEffectHash(
  target: string,
  method: string,
  payload?: JsonValue | ReadonlyArray<readonly [string, string]>,
): string {
  const normMethod = method.trim().toUpperCase();
  const normTarget = target.trim();
  let normalizedPayload: JsonValue = null;
  if (payload !== undefined) {
    if (isStringPairArray(payload)) {
      const pairs: JsonValue[] = [];
      for (const pair of payload) {
        const key = pair[0];
        const val = pair[1];
        if (VOLATILE_FORM_KEYS.has(key.toLowerCase())) continue;
        pairs.push([key, val]);
      }
      normalizedPayload = pairs;
    } else {
      normalizedPayload = normalizeJsonCanonical(payload);
    }
  }
  return createHash("sha256")
    .update(JSON.stringify({ method: normMethod, target: normTarget, payload: normalizedPayload }))
    .digest("hex");
}

export interface HttpMutationOutcomeInput {
  readonly requestUrl: string;
  readonly finalUrl: string;
  readonly initialStatus: number;
  readonly finalStatus: number;
  readonly redirected: boolean;
  readonly contentType?: string;
  readonly bodyText?: string;
}

export interface ClassifiedMutationOutcome {
  readonly ok: boolean;
  readonly state: TerminalEffectState;
}

const LOGIN_PATH_RE = /\/(?:login|signin|sign-in|auth\/login)(?:[/?#]|$)/i;
const FAILED_STATUS_VALUES = new Set(["error", "failed", "rejected", "invalid"]);

function bulkItemFailed(item: JsonValue): boolean {
  if (!isJsonObject(item)) return false;
  if (item.ok === false || item.success === false) return true;
  if (item.error !== undefined && item.error !== null && item.error !== false && item.error !== "") return true;
  const status = isText(item.status) ? item.status.trim().toLowerCase() : "";
  return FAILED_STATUS_VALUES.has(status);
}

/** Classify an HTTP mutation response into `acknowledged` | `unknown` | `rejected`. */
export function classifyHttpMutationOutcome(input: HttpMutationOutcomeInput): ClassifiedMutationOutcome {
  if (input.finalStatus === 307 || input.finalStatus === 308) {
    return { ok: false, state: "unknown" };
  }
  const isLoginReq = LOGIN_PATH_RE.test(input.requestUrl);
  if (!isLoginReq && LOGIN_PATH_RE.test(input.finalUrl)) {
    return { ok: false, state: "rejected" };
  }
  if (
    input.redirected
    && [301, 302, 303, 307, 308].includes(input.initialStatus)
    && input.finalStatus >= 400
  ) {
    return { ok: false, state: "unknown" };
  }
  if ([502, 503, 504].includes(input.initialStatus) || [502, 503, 504].includes(input.finalStatus)) {
    return { ok: false, state: "unknown" };
  }
  if (input.finalStatus < 200 || input.finalStatus >= 300) {
    return { ok: false, state: "rejected" };
  }
  const rawBody = input.bodyText ?? "";
  if (input.finalStatus === 204 && !rawBody.trim()) {
    return { ok: true, state: "acknowledged" };
  }
  const ctype = (input.contentType ?? "").toLowerCase();
  const trimmed = rawBody.trimStart();
  if (ctype.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return { ok: false, state: "rejected" };
    }
    if (isJsonArray(parsed)) {
      const failedCount = parsed.filter((item) => bulkItemFailed(item)).length;
      if (failedCount === 0) return { ok: true, state: "acknowledged" };
      return { ok: false, state: failedCount < parsed.length ? "unknown" : "rejected" };
    }
    if (isJsonObject(parsed)) {
      const results = parsed.results ?? parsed.items;
      if (isJsonArray(results) && results.length > 0) {
        const failedCount = results.filter((item) => bulkItemFailed(item)).length;
        if (failedCount > 0) {
          return { ok: false, state: failedCount < results.length ? "unknown" : "rejected" };
        }
      }
      const failedNum = isJsonNumber(parsed.failed) ? parsed.failed : 0;
      const succeededNum = isJsonNumber(parsed.succeeded)
        ? parsed.succeeded
        : isJsonNumber(parsed.created)
          ? parsed.created
          : isJsonNumber(parsed.updated)
            ? parsed.updated
            : 0;
      if (failedNum > 0) {
        return { ok: false, state: succeededNum > 0 ? "unknown" : "rejected" };
      }
      if (bulkItemFailed(parsed)) return { ok: false, state: "rejected" };
    }
  }
  return { ok: true, state: "acknowledged" };
}

export interface ConfirmEndpoint {
  readonly url: string;
  readonly fields?: ReadonlyArray<readonly [string, string]>;
}

const CONFIRM_ACTION_SEGMENTS = new Set(["confirm", "xac-nhan", "xac_nhan", "verify", "review", "checkout", "step2", "step-2"]);
const TRAILING_VERB_SEGMENTS = new Set([
  ...CONFIRM_ACTION_SEGMENTS,
  "approve", "reject", "edit", "update", "delete", "cancel", "pay", "send", "process", "submit",
  "duyet", "tu-choi", "chinh-sua", "cap-nhat", "xoa", "gui",
]);
const CREATE_ACTION_SEGMENTS = new Set(["create", "new", "add", "tao", "tao-moi", "them", "submit"]);
const DESTRUCTIVE_VERBS = new Set(["delete", "cancel", "reject", "xoa", "tu-choi"]);
const KNOWN_ID_KEYS = new Set(["id", "order_id", "record_id", "request_id", "voucher_id", "item_id", "doc_id"]);

interface EntityIdentity {
  readonly keys: ReadonlyMap<string, string>;
  readonly leafPair: readonly [string, string] | null;
  readonly rootSegment: string;
  readonly resourceSegments: readonly string[];
  readonly actionVerb: string;
  readonly path: string;
}

function extractEntityIdentity(endpoint: ConfirmEndpoint): EntityIdentity {
  const keys = new Map<string, string>();
  let leafPair: readonly [string, string] | null = null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint.url, "http://localhost");
  } catch {
    parsedUrl = new URL("http://localhost/");
  }
  const segments = parsedUrl.pathname.split("/").filter(Boolean);
  const rootSegment = (segments[0] ?? "").toLowerCase();
  const resourceSegments = segments.map((s) => s.toLowerCase());
  let actionVerb = "";
  while (resourceSegments.length && TRAILING_VERB_SEGMENTS.has(resourceSegments.at(-1)!)) {
    const popped = resourceSegments.pop()!;
    if (!CONFIRM_ACTION_SEGMENTS.has(popped) && !actionVerb) actionVerb = popped;
  }
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (/^\d+$/.test(seg) || /^[A-Za-z]{1,6}[-_]?\d{2,}$/.test(seg)) {
      const ctx = i > 0 ? segments[i - 1]!.toLowerCase() : "root";
      const val = seg.toLowerCase();
      keys.set(`path:${ctx}`, val);
      leafPair = [ctx, val];
      if (ctx && ctx !== "root") {
        const singular = ctx.endsWith("s") && ctx.length > 2 ? ctx.slice(0, -1) : ctx;
        keys.set(`entity:${singular}_id`, val);
      }
    }
  }
  if (leafPair !== null) keys.set("entity:id", leafPair[1]);

  for (const [qk, qv] of parsedUrl.searchParams.entries()) {
    const normKey = qk.trim().toLowerCase();
    const normVal = qv.trim().toLowerCase();
    if (normVal && (normKey === "id" || normKey.endsWith("_id"))) {
      keys.set(`entity:${normKey}`, normVal);
    }
  }
  for (const [fk, fv] of endpoint.fields ?? []) {
    const normKey = fk.trim().toLowerCase();
    const normVal = fv.trim().toLowerCase();
    if (normVal && (normKey === "id" || normKey.endsWith("_id") || KNOWN_ID_KEYS.has(normKey))) {
      keys.set(`entity:${normKey}`, normVal);
    }
  }
  const genericId = keys.get("entity:id");
  if (genericId && rootSegment && !CONFIRM_ACTION_SEGMENTS.has(rootSegment)) {
    const singular = rootSegment.endsWith("s") && rootSegment.length > 2 ? rootSegment.slice(0, -1) : rootSegment;
    if (!keys.has(`entity:${singular}_id`)) keys.set(`entity:${singular}_id`, genericId);
  }
  return {
    keys,
    leafPair,
    rootSegment,
    resourceSegments,
    actionVerb,
    path: parsedUrl.pathname.replace(/\/+$/, ""),
  };
}

function sameSegments(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i]);
}

/** True only when a 2-step confirmation form is positively linked to the same resource and non-conflicting action. */
export function validateConfirmEntityLinkage(
  parent: ConfirmEndpoint,
  candidate: ConfirmEndpoint,
  opts: { readonly isPrgConfirm?: boolean } = {},
): boolean {
  const isPrg = Boolean(opts.isPrgConfirm);
  const p = extractEntityIdentity(parent);
  const c = extractEntityIdentity(candidate);

  if ((p.actionVerb && c.actionVerb && p.actionVerb !== c.actionVerb)
    || (DESTRUCTIVE_VERBS.has(c.actionVerb) && p.actionVerb !== c.actionVerb)) {
    return false;
  }
  for (const [k, v] of p.keys) {
    const cv = c.keys.get(k);
    if (cv !== undefined && cv !== v) return false;
  }
  if (
    p.leafPair !== null
    && c.leafPair !== null
    && (p.leafPair[0] !== c.leafPair[0] || p.leafPair[1] !== c.leafPair[1])
    && !(isPrg && CONFIRM_ACTION_SEGMENTS.has(c.leafPair[0]))
  ) {
    return false;
  }
  if (
    p.rootSegment
    && c.rootSegment
    && p.rootSegment !== c.rootSegment
    && !CONFIRM_ACTION_SEGMENTS.has(c.rootSegment)
  ) {
    return false;
  }
  const parentIsCreate = p.resourceSegments.length > 0 && CREATE_ACTION_SEGMENTS.has(p.resourceSegments.at(-1)!);
  if (
    p.resourceSegments.length >= 2
    && c.resourceSegments.length >= 2
    && !sameSegments(p.resourceSegments, c.resourceSegments)
    && !parentIsCreate
    && !(isPrg && CONFIRM_ACTION_SEGMENTS.has(c.rootSegment))
  ) {
    return false;
  }
  const parentEntityId = p.keys.get("entity:id");
  if (
    c.resourceSegments.length >= 2
    && !sameSegments(c.resourceSegments, p.resourceSegments)
    && parentEntityId !== undefined
    && !CREATE_ACTION_SEGMENTS.has(c.resourceSegments.at(-1)!)
    && parentEntityId !== c.resourceSegments.at(-1)
    && !(isPrg && CONFIRM_ACTION_SEGMENTS.has(c.rootSegment))
  ) {
    return false;
  }
  // Reject internal slug/field contradiction on the candidate itself (e.g. /orders/alpha/confirm carrying order_id=beta).
  if (c.resourceSegments.length >= 2 && !CREATE_ACTION_SEGMENTS.has(c.resourceSegments.at(-1)!)) {
    const slug = c.resourceSegments.at(-1)!;
    const ctx = c.resourceSegments.at(-2)!;
    const singular = ctx.endsWith("s") && ctx.length > 2 ? ctx.slice(0, -1) : ctx;
    const scopedField = c.keys.get(`entity:${singular}_id`);
    if (scopedField !== undefined && scopedField !== slug) return false;
  }

  const sharedLeaf = (p.leafPair !== null && c.leafPair !== null
    && p.leafPair[0] === c.leafPair[0] && p.leafPair[1] === c.leafPair[1])
    || (p.resourceSegments.length >= 2 && sameSegments(p.resourceSegments, c.resourceSegments));
  let sharedEntityKey = false;
  for (const [k, v] of p.keys) {
    if (k.startsWith("entity:") && c.keys.get(k) === v) {
      sharedEntityKey = true;
      break;
    }
  }
  const linkedPath = c.path === p.path
    || (Boolean(p.path) && c.path.startsWith(`${p.path}/`))
    || (Boolean(c.path) && p.path.startsWith(`${c.path}/`));
  return isPrg || sharedLeaf || sharedEntityKey || linkedPath;
}

export interface SmtpOutcome {
  readonly ok: boolean;
  readonly accepted: readonly string[];
  readonly refused: Readonly<Record<string, readonly [number, string]>>;
  readonly unattempted: readonly string[];
}

/** Classify SMTP recipient results so an early abort before DATA never marks unattempted recipients acknowledged. */
export function classifySmtpRefusalOutcome(
  recipients: readonly string[],
  refused: Readonly<Record<string, readonly [number, string]>>,
  abortedBeforeData: boolean,
): SmtpOutcome {
  const unattempted: string[] = [];
  const accepted: string[] = [];
  for (const rcpt of recipients) {
    if (Object.hasOwn(refused, rcpt)) continue;
    if (abortedBeforeData) unattempted.push(rcpt);
    else accepted.push(rcpt);
  }
  return {
    ok: Object.keys(refused).length === 0 && unattempted.length === 0,
    accepted,
    refused,
    unattempted,
  };
}
