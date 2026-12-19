// Deterministic retry policy for a failed CI job.
//
// Classifies the failure log into transient categories (network errors,
// package registry 5xx responses, runner eviction) that are worth an automatic
// retry, and deterministic categories (syntax, typecheck, assertion, lint) that
// should fail fast. Retries are bounded by a max-attempt budget and spaced with
// a capped exponential backoff without jitter, so the same input always yields
// the same decision. Zero runtime dependencies.

export type CiFailureCategory =
  | "network"
  | "registry_5xx"
  | "runner_eviction"
  | "syntax"
  | "typecheck"
  | "assertion"
  | "lint"
  | "unknown";

export type CiRetryReason =
  | "TRANSIENT_FAILURE"
  | "DETERMINISTIC_FAILURE"
  | "UNCLASSIFIED_FAILURE"
  | "ATTEMPTS_EXHAUSTED";

export interface CiRetryPolicy {
  /** Total attempts allowed, including the first run. Default 3. */
  maxAttempts?: number;
  /** Delay before the first retry, in milliseconds. Default 1000. */
  baseDelayMs?: number;
  /** Growth factor applied per retry. Default 2. */
  multiplier?: number;
  /** Upper bound on any single backoff delay, in milliseconds. Default 60000. */
  maxDelayMs?: number;
}

export interface CiRetryInput {
  /** Raw or normalized log output of the failed attempt. */
  log: string;
  /** 1-based number of the attempt that just failed. Default 1. */
  attempt?: number;
  policy?: CiRetryPolicy;
}

export interface CiRetryDecision {
  shouldRetry: boolean;
  category: CiFailureCategory;
  reason: CiRetryReason;
  /** Log line that determined the category, or null when unclassified. */
  evidence: string | null;
  attempt: number;
  maxAttempts: number;
  /** Retries left for this job after this decision is applied. */
  retriesRemaining: number;
  /** Delay before the next attempt; 0 when not retrying. */
  delayMs: number;
}

interface CategoryRule {
  category: CiFailureCategory;
  pattern: RegExp;
}

// Deterministic failures are checked first: a real code error must never be
// masked by incidental network noise in the same log.
const FAIL_FAST_RULES: readonly CategoryRule[] = [
  { category: "syntax", pattern: /\bSyntaxError\b|\bTS1\d{3}\b|unexpected token|parse error/i },
  { category: "typecheck", pattern: /\berror TS\d{4}\b|\bis not assignable to (type|parameter)\b|type ?check(ing)? failed/i },
  { category: "assertion", pattern: /\bAssertionError\b|\bexpected .+ to (be|equal|deep|have|contain)\b|assertion failed/i },
  { category: "lint", pattern: /\beslint\b.*\berror\b|\d+ problems? \(\d+ errors?|\blint(ing)? failed\b|\bprettier\b.*\bcheck failed\b/i },
];

const TRANSIENT_RULES: readonly CategoryRule[] = [
  {
    category: "runner_eviction",
    pattern: /runner (has received a shutdown signal|lost communication|was evicted)|\bevicted\b|\bpreempted\b|lost communication with the server/i,
  },
  {
    category: "registry_5xx",
    pattern: /\b(npm|yarn|pnpm|pip|registry|docker|maven|gradle|cargo)\b.*\b(50[0-4])\b|\b50[0-4] (Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)\b/i,
  },
  {
    category: "network",
    pattern: /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EPIPE)\b|socket hang up|connection (reset|timed out)|TLS handshake timeout/i,
  },
];

const DEFAULT_POLICY: Required<CiRetryPolicy> = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  multiplier: 2,
  maxDelayMs: 60_000,
};

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

function requireAtLeast(name: string, value: number, min: number): number {
  if (!Number.isFinite(value) || value < min) {
    throw new RangeError(`${name} must be a finite number >= ${min}, got ${value}`);
  }
  return value;
}

function resolvePolicy(policy: CiRetryPolicy = {}): Required<CiRetryPolicy> {
  return {
    maxAttempts: requirePositiveInteger("maxAttempts", policy.maxAttempts ?? DEFAULT_POLICY.maxAttempts),
    baseDelayMs: requireAtLeast("baseDelayMs", policy.baseDelayMs ?? DEFAULT_POLICY.baseDelayMs, 0),
    multiplier: requireAtLeast("multiplier", policy.multiplier ?? DEFAULT_POLICY.multiplier, 1),
    maxDelayMs: requireAtLeast("maxDelayMs", policy.maxDelayMs ?? DEFAULT_POLICY.maxDelayMs, 0),
  };
}

function classify(log: string): { category: CiFailureCategory; evidence: string | null } {
  const lines = log.split(/\r?\n/);
  for (const rules of [FAIL_FAST_RULES, TRANSIENT_RULES]) {
    for (const rule of rules) {
      const line = lines.find((candidate) => rule.pattern.test(candidate));
      if (line !== undefined) return { category: rule.category, evidence: line.trim() };
    }
  }
  return { category: "unknown", evidence: null };
}

function isTransient(category: CiFailureCategory): boolean {
  return TRANSIENT_RULES.some((rule) => rule.category === category);
}

/** Capped exponential backoff before the retry that follows `attempt`. */
export function computeBackoffMs(attempt: number, policy?: CiRetryPolicy): number {
  const { baseDelayMs, multiplier, maxDelayMs } = resolvePolicy(policy);
  requirePositiveInteger("attempt", attempt);
  return Math.min(maxDelayMs, baseDelayMs * multiplier ** (attempt - 1));
}

/**
 * Decide whether a failed CI job should be retried automatically.
 *
 * Only transient failures are retried, and only while attempts remain.
 * Deterministic and unclassified failures fail fast.
 */
export function evaluateCiRetry(input: CiRetryInput): CiRetryDecision {
  const policy = resolvePolicy(input.policy);
  const attempt = requirePositiveInteger("attempt", input.attempt ?? 1);
  const { maxAttempts } = policy;
  const attemptsLeft = Math.max(0, maxAttempts - attempt);
  const { category, evidence } = classify(input.log);

  const failFast = (reason: CiRetryReason): CiRetryDecision => ({
    shouldRetry: false,
    category,
    reason,
    evidence,
    attempt,
    maxAttempts,
    retriesRemaining: attemptsLeft,
    delayMs: 0,
  });

  if (category === "unknown") return failFast("UNCLASSIFIED_FAILURE");
  if (!isTransient(category)) return failFast("DETERMINISTIC_FAILURE");
  if (attemptsLeft === 0) return failFast("ATTEMPTS_EXHAUSTED");
  return {
    ...failFast("TRANSIENT_FAILURE"),
    shouldRetry: true,
    retriesRemaining: attemptsLeft - 1,
    delayMs: computeBackoffMs(attempt, policy),
  };
}
