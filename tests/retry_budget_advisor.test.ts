import { describe, expect, it } from "vitest";
import { adviseRetryBudget } from "../src/retry_budget_advisor.js";
import type { RetryFailure } from "../src/retry_advice.js";
import type { HistoryRun } from "../src/history.js";

const NETWORK: RetryFailure = {
  testId: "api > fetches",
  message: "Error: connect ECONNREFUSED 127.0.0.1:5432",
};
const ASSERTION: RetryFailure = {
  testId: "math > adds",
  message: "AssertionError: expected 1 to be 2",
};
const OPAQUE: RetryFailure = { testId: "misc > runs", message: "something odd happened" };

function runs(testId: string, outcomes: string): HistoryRun[] {
  return [...outcomes].map((outcome, index) => ({
    testId,
    passed: outcome === "p",
    runId: `run-${index}`,
  }));
}

describe("adviseRetryBudget", () => {
  it("retries a transient infra failure on the first attempt", () => {
    const decision = adviseRetryBudget({ failures: [NETWORK] });

    expect(decision).toMatchObject({
      action: "retry",
      shouldRetry: true,
      reasons: ["TRANSIENT_FAILURE"],
      attempt: 1,
      maxAttempts: 3,
      retriesRemaining: 1,
    });
    expect(decision.advice.classification).toBe("transient");
  });

  it("escalates a deterministic regression to a code fix without retrying", () => {
    const decision = adviseRetryBudget({ failures: [ASSERTION] });

    expect(decision).toMatchObject({
      action: "escalate_code_fix",
      shouldRetry: false,
      reasons: ["DETERMINISTIC_FAILURE"],
      retriesRemaining: 2,
    });
  });

  it("escalates to a code fix when any failure is deterministic", () => {
    const decision = adviseRetryBudget({ failures: [NETWORK, ASSERTION] });

    expect(decision.action).toBe("escalate_code_fix");
    expect(decision.advice.counts).toEqual({ transient: 1, deterministic: 1, unknown: 0 });
  });

  it("asks for investigation when a failure cannot be classified", () => {
    const decision = adviseRetryBudget({ failures: [NETWORK, OPAQUE] });

    expect(decision).toMatchObject({
      action: "investigate",
      shouldRetry: false,
      reasons: ["UNCLASSIFIED_FAILURE"],
    });
  });

  it("asks for investigation when the job reports no failures", () => {
    const decision = adviseRetryBudget({ failures: [] });

    expect(decision).toMatchObject({
      action: "investigate",
      shouldRetry: false,
      reasons: ["NO_FAILURES"],
      retriesRemaining: 2,
    });
  });

  it("uses base-branch history to retry a known flaky test", () => {
    const flaky: RetryFailure = { testId: "ui > renders", message: "something odd happened" };
    const decision = adviseRetryBudget({
      failures: [flaky],
      history: runs("ui > renders", "ppppfppppf"),
    });

    expect(decision.action).toBe("retry");
    expect(decision.advice.reasons).toEqual(["KNOWN_FLAKY_TEST"]);
  });

  it("uses base-branch history to escalate a test that is stable on base", () => {
    const regression: RetryFailure = { testId: "ui > renders", message: "something odd happened" };
    const decision = adviseRetryBudget({
      failures: [regression],
      history: runs("ui > renders", "pppppppppp"),
    });

    expect(decision.action).toBe("escalate_code_fix");
  });

  it("retries on the second-to-last attempt and leaves no retries afterwards", () => {
    const decision = adviseRetryBudget({ failures: [NETWORK], attempt: 2 });

    expect(decision).toMatchObject({ action: "retry", attempt: 2, retriesRemaining: 0 });
  });

  it("escalates to infra once the per-job attempt limit is reached", () => {
    const decision = adviseRetryBudget({ failures: [NETWORK], attempt: 3 });

    expect(decision).toMatchObject({
      action: "escalate_infra",
      shouldRetry: false,
      reasons: ["TRANSIENT_FAILURE", "ATTEMPTS_EXHAUSTED"],
      retriesRemaining: 0,
    });
  });

  it("treats attempts beyond the limit as exhausted", () => {
    const decision = adviseRetryBudget({
      failures: [NETWORK],
      attempt: 5,
      policy: { maxAttempts: 2 },
    });

    expect(decision).toMatchObject({ action: "escalate_infra", retriesRemaining: 0 });
  });

  it("escalates to infra when the shared retry budget is spent", () => {
    const decision = adviseRetryBudget({
      failures: [NETWORK],
      policy: { budgetRemaining: 0 },
    });

    expect(decision).toMatchObject({
      action: "escalate_infra",
      reasons: ["TRANSIENT_FAILURE", "BUDGET_EXHAUSTED"],
      retriesRemaining: 2,
    });
  });

  it("reports both exhaustion reasons in a stable order", () => {
    const decision = adviseRetryBudget({
      failures: [NETWORK],
      attempt: 1,
      policy: { maxAttempts: 1, budgetRemaining: 0 },
    });

    expect(decision.reasons).toEqual(["TRANSIENT_FAILURE", "ATTEMPTS_EXHAUSTED", "BUDGET_EXHAUSTED"]);
  });

  it("retries while any shared budget remains", () => {
    const decision = adviseRetryBudget({
      failures: [NETWORK],
      policy: { maxAttempts: 5, budgetRemaining: 1 },
    });

    expect(decision).toMatchObject({ action: "retry", maxAttempts: 5, retriesRemaining: 3 });
  });

  it("never retries a deterministic failure even with budget to spare", () => {
    const decision = adviseRetryBudget({
      failures: [ASSERTION],
      policy: { maxAttempts: 10, budgetRemaining: 100 },
    });

    expect(decision.shouldRetry).toBe(false);
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects an invalid attempt %s", (attempt) => {
    expect(() => adviseRetryBudget({ failures: [NETWORK], attempt })).toThrow(RangeError);
  });

  it.each([0, -2, 2.5, Infinity])("rejects an invalid maxAttempts %s", (maxAttempts) => {
    expect(() => adviseRetryBudget({ failures: [NETWORK], policy: { maxAttempts } })).toThrow(
      RangeError,
    );
  });

  it.each([-1, 0.5, Number.NaN])("rejects an invalid budgetRemaining %s", (budgetRemaining) => {
    expect(() =>
      adviseRetryBudget({ failures: [NETWORK], policy: { budgetRemaining } }),
    ).toThrow(RangeError);
  });

  it("propagates invalid failure messages from the classifier", () => {
    const bad = [{ testId: "x" }] as unknown as RetryFailure[];
    expect(() => adviseRetryBudget({ failures: bad })).toThrow(TypeError);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const failures = [NETWORK, { ...NETWORK, testId: "api > lists" }];
    const history = runs("api > fetches", "ppf");
    const policy = { maxAttempts: 4, budgetRemaining: 2 };
    const snapshot = JSON.stringify({ failures, history, policy });

    const first = adviseRetryBudget({ failures, history, attempt: 2, policy });
    const second = adviseRetryBudget({ failures, history, attempt: 2, policy });

    expect(second).toEqual(first);
    expect(JSON.stringify({ failures, history, policy })).toBe(snapshot);
  });
});
