// Deterministic retry-budget advice for a failing CI job.
//
// Builds on the per-run classification from retry_advice and decides whether
// the job should be auto-retried (flake/infra) within its retry budget, or
// escalated: either to a code fix (deterministic regression), to the infra
// owners (transient failures that outlived the budget), or to a human when the
// failure cannot be classified. Zero runtime dependencies beyond sibling
// modules; inputs are treated as read-only and the same input always produces
// the same output.

import { adviseRetry } from "./retry_advice.js";
import type { RetryAdvice, RetryFailure } from "./retry_advice.js";
import type { HistoryRun } from "./history.js";

export type RetryBudgetAction = "retry" | "escalate_code_fix" | "escalate_infra" | "investigate";

export type RetryBudgetReason =
  | "TRANSIENT_FAILURE"
  | "DETERMINISTIC_FAILURE"
  | "UNCLASSIFIED_FAILURE"
  | "ATTEMPTS_EXHAUSTED"
  | "BUDGET_EXHAUSTED"
  | "NO_FAILURES";

export interface RetryBudgetPolicy {
  /** Total attempts allowed for one job, including the first run. Default 3. */
  maxAttempts?: number;
  /** Retries still available in a shared (e.g. per-day) budget. Default unlimited. */
  budgetRemaining?: number;
}

export interface RetryBudgetInput {
  /** Failures observed in the current attempt. */
  failures: readonly RetryFailure[];
  /** Base-branch history used to spot known flakes and persistent failures. */
  history?: readonly HistoryRun[];
  /** 1-based number of the attempt that just failed. Default 1. */
  attempt?: number;
  policy?: RetryBudgetPolicy;
}

export interface RetryBudgetDecision {
  action: RetryBudgetAction;
  shouldRetry: boolean;
  /** Decision reasons, most significant first. */
  reasons: RetryBudgetReason[];
  attempt: number;
  maxAttempts: number;
  /** Retries left for this job after this decision is applied. */
  retriesRemaining: number;
  /** Underlying per-failure classification. */
  advice: RetryAdvice;
}

const DEFAULT_MAX_ATTEMPTS = 3;

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

function requireBudget(value: number): number {
  if (Number.isNaN(value) || value < 0 || (Number.isFinite(value) && !Number.isInteger(value))) {
    throw new RangeError(`budgetRemaining must be a non-negative integer, got ${value}`);
  }
  return value;
}

/**
 * Recommend whether a failing CI job should be auto-retried or escalated.
 *
 * A job is retried only when every failure looks transient and both the
 * per-job attempt limit and the shared retry budget still allow it.
 */
export function adviseRetryBudget(input: RetryBudgetInput): RetryBudgetDecision {
  const attempt = requirePositiveInteger("attempt", input.attempt ?? 1);
  const maxAttempts = requirePositiveInteger(
    "maxAttempts",
    input.policy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
  );
  const budgetRemaining = requireBudget(input.policy?.budgetRemaining ?? Infinity);

  const advice = adviseRetry(input.failures, input.history ?? []);
  const attemptsLeft = Math.max(0, maxAttempts - attempt);
  const decide = (action: RetryBudgetAction, reasons: RetryBudgetReason[]): RetryBudgetDecision => {
    const shouldRetry = action === "retry";
    return {
      action,
      shouldRetry,
      reasons,
      attempt,
      maxAttempts,
      retriesRemaining: shouldRetry ? attemptsLeft - 1 : attemptsLeft,
      advice,
    };
  };

  if (input.failures.length === 0) return decide("investigate", ["NO_FAILURES"]);
  if (advice.classification === "deterministic") {
    return decide("escalate_code_fix", ["DETERMINISTIC_FAILURE"]);
  }
  if (advice.classification === "unknown") return decide("investigate", ["UNCLASSIFIED_FAILURE"]);

  const exhausted: RetryBudgetReason[] = [];
  if (attemptsLeft === 0) exhausted.push("ATTEMPTS_EXHAUSTED");
  if (budgetRemaining === 0) exhausted.push("BUDGET_EXHAUSTED");
  if (exhausted.length > 0) return decide("escalate_infra", ["TRANSIENT_FAILURE", ...exhausted]);
  return decide("retry", ["TRANSIENT_FAILURE"]);
}
