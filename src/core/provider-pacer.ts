/**
 * Dual-layer adaptive provider pacer and phantom-slot accounting.
 *
 * Hard layer: optional shared concurrency slots, atomic RPM sliding window, shared cross-instance
 * 429 cooldowns, unified Retry-After parsing (delta-seconds or HTTP-date, capped <= 120s), and
 * phantom slot + token-debt retention when an in-flight stream aborts after dispatch.
 * Soft layer: bounded TPM pacing (never a 60s sliding-window prison) with deadline-aware caps.
 *
 * Pure core domain module (zero adapter imports).
 */
export const MAX_RETRY_AFTER_MS = 120_000;

export interface DualLayerPacerOptions {
  /** Maximum concurrent in-flight requests per scope (0 = unbounded). */
  readonly maxConcurrent?: number;
  /** Hard requests-per-minute cap per scope (0 = unbounded). */
  readonly rpmLimit?: number;
  /** Soft tokens-per-minute target per scope (0 = unbounded). */
  readonly tpmLimit?: number;
  /** Clock hook for deterministic tests. */
  readonly now?: () => number;
  /** Delay hook for deterministic tests. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface AcquirePacerOptions {
  readonly estimatedTokens?: number;
  readonly remainingBudgetMs?: number;
  readonly signal?: AbortSignal;
}

export interface PacerLease {
  readonly waitMs: number;
  complete(actualTokens?: number): void;
  abortUncertain(estimatedTokens?: number, slotHoldMs?: number): void;
}

interface ScopeBucket {
  active: number;
  waiters: Array<() => void>;
  cooldownUntil: number;
  requestTimes: number[];
  tokenEvents: Array<{ at: number; tokens: number }>;
  phantomHolds: number[];
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted by user", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted by user", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Parse a Retry-After header (delta-seconds or HTTP-date), strictly clamped to [0, capMs]. */
export function parseRetryAfterMs(
  header: string | null | undefined,
  capMs = MAX_RETRY_AFTER_MS,
  nowMs = Date.now(),
): number {
  const safeCap = Math.max(0, Math.min(capMs, MAX_RETRY_AFTER_MS));
  if (!header) return Math.min(1000, safeCap);
  const trimmed = header.trim();
  if (!trimmed) return Math.min(1000, safeCap);
  const secs = Number(trimmed);
  if (Number.isFinite(secs)) return Math.min(Math.max(0, Math.round(secs * 1000)), safeCap);
  const when = Date.parse(trimmed);
  if (Number.isFinite(when)) return Math.min(Math.max(0, Math.round(when - nowMs)), safeCap);
  return Math.min(1000, safeCap);
}

/** Symmetric ±20% jitter so fleets of subagents do not retry in lockstep. */
export function jitterDelayMs(baseMs: number, randomUnit = Math.random()): number {
  const clampedRandom = Math.max(0, Math.min(1, randomUnit));
  return Math.max(0, Math.round(baseMs * (0.8 + clampedRandom * 0.4)));
}

export class DualLayerPacer {
  private readonly buckets = new Map<string, ScopeBucket>();
  private readonly maxConcurrent: number;
  private readonly rpmLimit: number;
  private readonly tpmLimit: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: DualLayerPacerOptions = {}) {
    this.maxConcurrent = Math.max(0, Math.floor(options.maxConcurrent ?? 0));
    this.rpmLimit = Math.max(0, Math.floor(options.rpmLimit ?? 0));
    this.tpmLimit = Math.max(0, Math.floor(options.tpmLimit ?? 0));
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  private bucketFor(scope: string): ScopeBucket {
    const key = scope || "default";
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { active: 0, waiters: [], cooldownUntil: 0, requestTimes: [], tokenEvents: [], phantomHolds: [] };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  private prune(bucket: ScopeBucket, nowMs: number): void {
    const cutoff = nowMs - 60_000;
    while (bucket.requestTimes.length && bucket.requestTimes[0]! <= cutoff) bucket.requestTimes.shift();
    while (bucket.tokenEvents.length && bucket.tokenEvents[0]!.at <= cutoff) bucket.tokenEvents.shift();
    bucket.phantomHolds = bucket.phantomHolds.filter((until) => until > nowMs);
  }

  /** Record a 429 / overload cooldown shared across all callers sharing `scope`. */
  onRateLimit(scope: string, delayMs: number): void {
    const bounded = Math.max(0, Math.min(delayMs, MAX_RETRY_AFTER_MS));
    if (bounded <= 0) return;
    const bucket = this.bucketFor(scope);
    const until = this.now() + bounded;
    if (until > bucket.cooldownUntil) bucket.cooldownUntil = until;
  }

  /** Remaining shared 429 cooldown in milliseconds for `scope`. */
  cooldownRemainingMs(scope: string): number {
    const bucket = this.buckets.get(scope || "default");
    if (!bucket) return 0;
    return Math.max(0, bucket.cooldownUntil - this.now());
  }

  /** Record phantom upstream slot + token debt when a dispatched stream is closed before finishing. */
  recordUncertainAbort(scope: string, estimatedTokens = 0, slotHoldMs = 20_000): void {
    const bucket = this.bucketFor(scope);
    const nowMs = this.now();
    this.prune(bucket, nowMs);
    if (slotHoldMs > 0) bucket.phantomHolds.push(nowMs + Math.min(slotHoldMs, 60_000));
    if (estimatedTokens > 0) bucket.tokenEvents.push({ at: nowMs, tokens: Math.round(estimatedTokens) });
  }

  /** Clear state (primarily for tests or explicit session teardown). */
  reset(scope?: string): void {
    if (scope === undefined) {
      this.buckets.clear();
      return;
    }
    this.buckets.delete(scope || "default");
  }

  async acquire(scope: string, options: AcquirePacerOptions = {}): Promise<PacerLease> {
    const bucket = this.bucketFor(scope);
    const signal = options.signal;
    const estimated = Math.max(0, Math.round(options.estimatedTokens ?? 0));
    let totalWaitMs = 0;

    // Layer 1a (Hard): Wait out shared 429 cooldown before acquiring a slot.
    const cooldownWait = Math.max(0, bucket.cooldownUntil - this.now());
    if (cooldownWait > 0) {
      const cappedCooldown = options.remainingBudgetMs !== undefined
        ? Math.min(cooldownWait, Math.max(0, options.remainingBudgetMs - 5_000))
        : cooldownWait;
      if (cappedCooldown > 0) {
        await this.sleepFn(cappedCooldown, signal);
        totalWaitMs += cappedCooldown;
      }
    }

    // Layer 1b (Hard): Bounded concurrency slot (includes active phantom holds from aborted streams).
    if (this.maxConcurrent > 0) {
      for (;;) {
        if (signal?.aborted) throw new DOMException("Aborted by user", "AbortError");
        const nowMs = this.now();
        this.prune(bucket, nowMs);
        if (bucket.active + bucket.phantomHolds.length < this.maxConcurrent) {
          bucket.active++;
          break;
        }
        if (bucket.active < this.maxConcurrent && bucket.phantomHolds.length > 0) {
          const nextRelease = Math.max(50, Math.min(...bucket.phantomHolds) - nowMs);
          await this.sleepFn(nextRelease, signal);
          totalWaitMs += nextRelease;
          continue;
        }
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            const idx = bucket.waiters.indexOf(wake);
            if (idx >= 0) bucket.waiters.splice(idx, 1);
            reject(new DOMException("Aborted by user", "AbortError"));
          };
          const wake = () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          };
          bucket.waiters.push(wake);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }

    let settled = false;
    const releaseSlot = () => {
      if (this.maxConcurrent <= 0) return;
      bucket.active = Math.max(0, bucket.active - 1);
      const next = bucket.waiters.shift();
      if (next) next();
    };

    try {
      // Layer 1c (Hard): Atomic RPM gate.
      if (this.rpmLimit > 0) {
        for (;;) {
          if (signal?.aborted) throw new DOMException("Aborted by user", "AbortError");
          const nowMs = this.now();
          this.prune(bucket, nowMs);
          if (bucket.requestTimes.length < this.rpmLimit) {
            bucket.requestTimes.push(nowMs);
            break;
          }
          const waitMs = Math.max(50, bucket.requestTimes[0]! + 60_000 - nowMs);
          await this.sleepFn(waitMs, signal);
          totalWaitMs += waitMs;
        }
      }

      // Layer 2 (Soft): Bounded TPM pacing (at most once per acquire; never traps callers in a 60s prison).
      if (this.tpmLimit > 0 && estimated > 0) {
        const nowMs = this.now();
        this.prune(bucket, nowMs);
        const usedTokens = bucket.tokenEvents.reduce((sum, ev) => sum + ev.tokens, 0);
        if (usedTokens + estimated > this.tpmLimit && bucket.tokenEvents.length > 0) {
          const remMs = options.remainingBudgetMs;
          const capMs = remMs === undefined
            ? 12_000
            : remMs >= 100_000
              ? 12_000
              : remMs >= 55_000
                ? 4_000
                : 0;
          if (capMs > 0) {
            const oldestWait = Math.max(0, bucket.tokenEvents[0]!.at + 60_000 - nowMs);
            const softWait = Math.min(capMs, oldestWait);
            if (softWait > 0) {
              await this.sleepFn(softWait, signal);
              totalWaitMs += softWait;
            }
          }
        }
      }
    } catch (error) {
      releaseSlot();
      throw error;
    }

    return {
      waitMs: totalWaitMs,
      complete: (actualTokens?: number) => {
        if (settled) return;
        settled = true;
        const booked = Math.max(0, Math.round(actualTokens ?? estimated));
        if (booked > 0 && this.tpmLimit > 0) {
          bucket.tokenEvents.push({ at: this.now(), tokens: booked });
        }
        releaseSlot();
      },
      abortUncertain: (abortTokens?: number, slotHoldMs = 20_000) => {
        if (settled) return;
        settled = true;
        this.recordUncertainAbort(scope, abortTokens ?? estimated, slotHoldMs);
        releaseSlot();
      },
    };
  }
}

/** Shared passive process-wide pacer for cross-subagent 429 cooldown sharing (0ms overhead when healthy). */
export const sharedProviderPacer = new DualLayerPacer();
