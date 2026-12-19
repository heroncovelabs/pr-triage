import { describe, expect, it } from "vitest";
import { computeBackoffMs, evaluateCiRetry } from "../src/ci_retry_policy_engine.js";

describe("evaluateCiRetry classification", () => {
  it.each([
    ["network", "npm ERR! code ECONNRESET\nnpm ERR! network aborted"],
    ["network", "Error: socket hang up"],
    ["registry_5xx", "npm ERR! 503 Service Unavailable - GET https://registry.npmjs.org/left-pad"],
    ["registry_5xx", "Error response from daemon: 502 Bad Gateway"],
    ["runner_eviction", "The runner has received a shutdown signal."],
    ["runner_eviction", "Pod was evicted due to node memory pressure"],
  ] as const)("retries transient %s failures", (category, log) => {
    const decision = evaluateCiRetry({ log });
    expect(decision.category).toBe(category);
    expect(decision.shouldRetry).toBe(true);
    expect(decision.reason).toBe("TRANSIENT_FAILURE");
    expect(decision.delayMs).toBe(1000);
  });

  it.each([
    ["syntax", "SyntaxError: Unexpected token '}'"],
    ["syntax", "src/a.ts(3,1): error TS1005: ';' expected."],
    ["typecheck", "src/a.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'."],
    ["assertion", "AssertionError: expected 1 to be 2"],
    ["lint", "✖ 3 problems (3 errors, 0 warnings)"],
  ] as const)("fails fast on deterministic %s failures", (category, log) => {
    const decision = evaluateCiRetry({ log, attempt: 1 });
    expect(decision).toMatchObject({
      category,
      shouldRetry: false,
      reason: "DETERMINISTIC_FAILURE",
      delayMs: 0,
      retriesRemaining: 2,
    });
  });

  it("prefers deterministic failures over transient noise in the same log", () => {
    const log = "npm WARN retry ECONNRESET\nAssertionError: expected 'a' to equal 'b'";
    const decision = evaluateCiRetry({ log });
    expect(decision.category).toBe("assertion");
    expect(decision.shouldRetry).toBe(false);
    expect(decision.evidence).toBe("AssertionError: expected 'a' to equal 'b'");
  });

  it("fails fast on unclassified or empty logs", () => {
    for (const log of ["Process completed with exit code 1.", ""]) {
      const decision = evaluateCiRetry({ log });
      expect(decision.category).toBe("unknown");
      expect(decision.reason).toBe("UNCLASSIFIED_FAILURE");
      expect(decision.shouldRetry).toBe(false);
      expect(decision.evidence).toBeNull();
    }
  });

  it("reports the trimmed matching line as evidence and handles CRLF", () => {
    const decision = evaluateCiRetry({ log: "step 1 ok\r\n  connect ETIMEDOUT 10.0.0.1:443  \r\n" });
    expect(decision.evidence).toBe("connect ETIMEDOUT 10.0.0.1:443");
  });
});

describe("evaluateCiRetry budgets and backoff", () => {
  const log = "npm ERR! 500 Internal Server Error";

  it("grows the delay exponentially and counts down retries", () => {
    const decisions = [1, 2, 3].map((attempt) =>
      evaluateCiRetry({ log, attempt, policy: { maxAttempts: 4 } }),
    );
    expect(decisions.map((d) => d.delayMs)).toEqual([1000, 2000, 4000]);
    expect(decisions.map((d) => d.retriesRemaining)).toEqual([2, 1, 0]);
    expect(decisions.every((d) => d.shouldRetry)).toBe(true);
  });

  it("stops retrying once the attempt budget is exhausted", () => {
    const decision = evaluateCiRetry({ log, attempt: 3 });
    expect(decision).toMatchObject({
      shouldRetry: false,
      reason: "ATTEMPTS_EXHAUSTED",
      category: "registry_5xx",
      retriesRemaining: 0,
      delayMs: 0,
      maxAttempts: 3,
    });
  });

  it("treats attempts beyond the budget as exhausted", () => {
    const decision = evaluateCiRetry({ log, attempt: 7, policy: { maxAttempts: 2 } });
    expect(decision.reason).toBe("ATTEMPTS_EXHAUSTED");
    expect(decision.retriesRemaining).toBe(0);
  });

  it("never retries when maxAttempts is 1", () => {
    expect(evaluateCiRetry({ log, policy: { maxAttempts: 1 } }).shouldRetry).toBe(false);
  });

  it("caps the delay at maxDelayMs", () => {
    const policy = { maxAttempts: 10, baseDelayMs: 5000, multiplier: 3, maxDelayMs: 30_000 };
    expect(evaluateCiRetry({ log, attempt: 2, policy }).delayMs).toBe(15_000);
    expect(evaluateCiRetry({ log, attempt: 3, policy }).delayMs).toBe(30_000);
    expect(evaluateCiRetry({ log, attempt: 9, policy }).delayMs).toBe(30_000);
  });

  it("is deterministic for identical input", () => {
    const input = { log, attempt: 2, policy: { maxAttempts: 5 } };
    expect(evaluateCiRetry(input)).toEqual(evaluateCiRetry(input));
  });
});

describe("computeBackoffMs", () => {
  it("uses defaults of 1s base, x2 growth, 60s cap", () => {
    expect([1, 2, 3, 6, 7, 20].map((a) => computeBackoffMs(a))).toEqual([
      1000, 2000, 4000, 32_000, 60_000, 60_000,
    ]);
  });

  it("falls back to defaults for explicitly undefined policy fields", () => {
    expect(computeBackoffMs(2, { baseDelayMs: undefined, maxDelayMs: undefined })).toBe(2000);
  });

  it("supports a constant delay with multiplier 1", () => {
    expect(computeBackoffMs(5, { baseDelayMs: 250, multiplier: 1 })).toBe(250);
  });
});

describe("input validation", () => {
  it.each([0, -1, 1.5, Number.NaN])("rejects attempt %s", (attempt) => {
    expect(() => evaluateCiRetry({ log: "", attempt })).toThrow(RangeError);
  });

  it.each([
    { maxAttempts: 0 },
    { maxAttempts: 2.5 },
    { baseDelayMs: -1 },
    { multiplier: 0.5 },
    { maxDelayMs: Number.POSITIVE_INFINITY },
  ])("rejects policy %o", (policy) => {
    expect(() => evaluateCiRetry({ log: "ECONNRESET", policy })).toThrow(RangeError);
  });
});
