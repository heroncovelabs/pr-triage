// Deterministic retry-budget policy for a single failed check/suite.
//
// Given the recent attempt history of one check (attempt number, outcome,
// timestamp, optional suite name) and a policy (max attempts, cooldown window,
// quarantine flag), decide whether the failed check may be retried now.
//
// Rules, evaluated in this order:
//   1. Quarantine: a quarantined suite never consumes further retries.
//   2. Attempt budget: history of the suite must hold fewer than `maxAttempts`
//      attempts; the current failure is the one being decided on.
//   3. Cooldown: if the most recent failed attempt is still inside the cooldown
//      window (`now - lastFailureAt < cooldownMs`), the retry must wait.
//
// History is treated as read-only and may be supplied in any order: attempts
// are isolated per suite (when `RetryAttempt.suite` is present and the policy
// sets `suite`), counted within the trailing `windowSize` attempts, and
// ordered by timestamp (then attempt number) to locate the most recent
// failure. Zero runtime dependencies; the same input always produces the same
// output.

export type RetryOutcome = "pass" | "fail" | "skipped";

export interface RetryAttempt {
  /** Check or suite identifier. Optional; when seen it isolates histories per suite. */
  suite?: string;
  /** 1-based attempt number within the suite. */
  attempt: number;
  outcome: RetryOutcome;
  /** Epoch milliseconds when the attempt finished. */
  timestamp: number;
}

export type RetryBudgetReason =
  | "RETRY_ALLOWED"
  | "QUARANTINED"
  | "MAX_ATTEMPTS_REACHED"
  | "COOLDOWN_ACTIVE";

export interface RetryBudgetPolicy {
  /** Total attempts allowed per suite, including the first run. Default 3. */
  maxAttempts?: number;
  /** Minimum milliseconds between a failed attempt and the next retry. Default 0. */
  cooldownMs?: number;
  /** Quarantined suites are not retried. Default false. */
  quarantine?: boolean;
  /** Only attempts belonging to this suite are considered. Default: all attempts. */
  suite?: string;
  /** Number of most recent attempts of the suite considered for the budget. Default unlimited. */
  windowSize?: number;
}

export interface RetryBudgetDecision {
  /** Whether the failed check may be retried right now. */
  allowed: boolean;
  reason: RetryBudgetReason;
  /** Attempts already consumed by the suite (most recent first, within the window). */
  attemptsUsed: number;
  maxAttempts: number;
  /** Additional attempts still available (0 once the budget is spent). */
  attemptsRemaining: number;
  /** Whether the suite is treated as quarantined. */
  quarantined: boolean;
  /** Epoch milliseconds before which a retry must not happen; 0 when a retry is allowed now. */
  retryAfterMs: number;
}

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_COOLDOWN_MS = 0;

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

function requireFinite(name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got ${value}`);
  }
  return value;
}

function validateAttempt(attempt: RetryAttempt, index: number): void {
  requirePositiveInteger(`attempt at index ${index}`, attempt.attempt);
  requireFinite(`timestamp at index ${index}`, attempt.timestamp);
  if (attempt.suite !== undefined && (typeof attempt.suite !== "string" || attempt.suite.length === 0)) {
    throw new TypeError(`suite at index ${index} must be a non-empty string when provided`);
  }
  if (attempt.outcome !== "pass" && attempt.outcome !== "fail" && attempt.outcome !== "skipped") {
    throw new TypeError(
      `Invalid outcome at index ${index}: expected "pass", "fail" or "skipped", got ${JSON.stringify(attempt.outcome)}`,
    );
  }
}

/**
 * Decide whether a failed check may retry under its per-suite retry budget.
 *
 * @param history Recent attempts, in any order; treated as read-only.
 * @param policy  Retry budget (max attempts, cooldown window, quarantine flag).
 * @param now     Epoch milliseconds used as the evaluation time. Defaults to the
 *                latest timestamp in history (or 0 when history is empty).
 */
export function evaluateRetryBudget(
  history: readonly RetryAttempt[],
  policy: RetryBudgetPolicy = {},
  now?: number,
): RetryBudgetDecision {
  const maxAttempts = requirePositiveInteger("maxAttempts", policy.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const cooldownMs = policy.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  if (typeof cooldownMs !== "number" || !Number.isFinite(cooldownMs) || cooldownMs < 0) {
    throw new RangeError(`cooldownMs must be a finite number >= 0, got ${cooldownMs}`);
  }
  const quarantined = policy.quarantine ?? false;
  if (typeof quarantined !== "boolean") {
    throw new TypeError(`quarantine must be a boolean, got ${JSON.stringify(quarantined)}`);
  }
  const windowSize =
    policy.windowSize === undefined ? undefined : requirePositiveInteger("windowSize", policy.windowSize);
  if (policy.suite !== undefined && (typeof policy.suite !== "string" || policy.suite.length === 0)) {
    throw new TypeError("suite must be a non-empty string when provided");
  }
  if (now !== undefined) requireFinite("now", now);

  history.forEach(validateAttempt);

  const scoped = policy.suite === undefined ? history : history.filter((a) => a.suite === policy.suite);
  // Chronological order: timestamp first, then attempt number as a tie-breaker.
  const ordered = [...scoped].sort((a, b) => a.timestamp - b.timestamp || a.attempt - b.attempt);
  const recent = windowSize === undefined ? ordered : ordered.slice(-windowSize);
  const attemptsUsed = recent.length;
  const attemptsRemaining = Math.max(0, maxAttempts - attemptsUsed);
  const evaluatedAt = now ?? (ordered.length > 0 ? ordered[ordered.length - 1].timestamp : 0);

  const decide = (allowed: boolean, reason: RetryBudgetReason, retryAfterMs: number): RetryBudgetDecision => ({
    allowed,
    reason,
    attemptsUsed,
    maxAttempts,
    attemptsRemaining,
    quarantined,
    retryAfterMs,
  });

  if (quarantined) return decide(false, "QUARANTINED", 0);
  if (attemptsUsed >= maxAttempts) return decide(false, "MAX_ATTEMPTS_REACHED", 0);

  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const attempt = recent[i];
    if (attempt.outcome !== "fail") continue;
    const readyAt = attempt.timestamp + cooldownMs;
    if (evaluatedAt < readyAt) return decide(false, "COOLDOWN_ACTIVE", readyAt);
    break;
  }

  return decide(true, "RETRY_ALLOWED", 0);
}
