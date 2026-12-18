import { describe, expect, it } from "vitest";
import { adviseRetry } from "../src/retry_advice.js";
import type { RetryFailure } from "../src/retry_advice.js";
import type { HistoryRun } from "../src/history.js";

function runs(testId: string, outcomes: string): HistoryRun[] {
  return [...outcomes].map((outcome, index) => ({
    testId,
    passed: outcome === "p",
    runId: `run-${index}`,
  }));
}

describe("adviseRetry", () => {
  it("returns NO_FAILURES and does not retry when there is nothing to judge", () => {
    expect(adviseRetry([])).toEqual({
      classification: "unknown",
      shouldRetry: false,
      reasons: ["NO_FAILURES"],
      counts: { transient: 0, deterministic: 0, unknown: 0 },
      failures: [],
    });
  });

  it("advises a retry for a network failure", () => {
    const advice = adviseRetry([
      { testId: "api > fetches", message: "Error: connect ECONNREFUSED 127.0.0.1:5432" },
    ]);

    expect(advice).toEqual({
      classification: "transient",
      shouldRetry: true,
      reasons: ["NETWORK_ERROR"],
      counts: { transient: 1, deterministic: 0, unknown: 0 },
      failures: [{ testId: "api > fetches", kind: "transient", reasons: ["NETWORK_ERROR"] }],
    });
  });

  it.each([
    ["getaddrinfo ENOTFOUND registry.npmjs.org", "DNS_FAILURE"],
    ["Error: read ETIMEDOUT", "NETWORK_TIMEOUT"],
    ["Error: Test timed out in 5000ms.", "TEST_TIMEOUT"],
    ["HTTP 429 Too Many Requests", "RATE_LIMITED"],
    ["Received 503 Service Unavailable from upstream", "UPSTREAM_UNAVAILABLE"],
    ["FATAL ERROR: JavaScript heap out of memory", "RESOURCE_EXHAUSTED"],
    ["ENOSPC: No space left on device, write", "RESOURCE_EXHAUSTED"],
    ["The runner has received a shutdown signal.", "RUNNER_LOST"],
    ["Cannot connect to the Docker daemon at unix:///var/run/docker.sock", "RUNNER_LOST"],
  ])("recognises %j as transient (%s)", (message, code) => {
    const advice = adviseRetry([{ message }]);

    expect(advice.classification).toBe("transient");
    expect(advice.shouldRetry).toBe(true);
    expect(advice.reasons).toEqual([code]);
  });

  it.each([
    ["AssertionError: expected 1 to be 2", "ASSERTION_FAILURE"],
    ["Expected: 3\nReceived: 4", "ASSERTION_FAILURE"],
    ["src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.", "TYPECHECK_OR_LINT_ERROR"],
    ["✖ 4 problems (4 errors, 0 warnings)", "TYPECHECK_OR_LINT_ERROR"],
    ["TypeError: Cannot read properties of undefined (reading 'id')", "RUNTIME_ERROR"],
    ["thread 'main' panicked at src/lib.rs:4:5", "RUNTIME_ERROR"],
    ["Error: Cannot find module './missing'", "MISSING_MODULE"],
    ["ModuleNotFoundError: No module named 'foo'", "MISSING_MODULE"],
  ])("recognises %j as deterministic (%s)", (message, code) => {
    const advice = adviseRetry([{ message }]);

    expect(advice.classification).toBe("deterministic");
    expect(advice.shouldRetry).toBe(false);
    expect(advice.reasons).toEqual([code]);
  });

  it("marks unrecognised failures as unknown and does not retry", () => {
    const advice = adviseRetry([{ testId: "t", message: "something odd happened" }]);

    expect(advice.classification).toBe("unknown");
    expect(advice.shouldRetry).toBe(false);
    expect(advice.reasons).toEqual(["UNRECOGNIZED_FAILURE"]);
    expect(advice.failures).toEqual([
      { testId: "t", kind: "unknown", reasons: ["UNRECOGNIZED_FAILURE"] },
    ]);
  });

  it("treats empty messages as unrecognised", () => {
    expect(adviseRetry([{ message: "" }]).reasons).toEqual(["UNRECOGNIZED_FAILURE"]);
  });

  it("does not retry when any failure is deterministic", () => {
    const advice = adviseRetry([
      { testId: "a", message: "socket hang up" },
      { testId: "b", message: "AssertionError: expected 'x' to equal 'y'" },
    ]);

    expect(advice.classification).toBe("deterministic");
    expect(advice.shouldRetry).toBe(false);
    expect(advice.counts).toEqual({ transient: 1, deterministic: 1, unknown: 0 });
    expect(advice.reasons).toEqual(["NETWORK_ERROR", "ASSERTION_FAILURE"]);
  });

  it("does not retry blindly when transient failures mix with unrecognised ones", () => {
    const advice = adviseRetry([
      { message: "ECONNRESET" },
      { message: "exit 1" },
    ]);

    expect(advice.classification).toBe("unknown");
    expect(advice.shouldRetry).toBe(false);
    expect(advice.counts).toEqual({ transient: 1, deterministic: 0, unknown: 1 });
    expect(advice.reasons).toEqual(["NETWORK_ERROR", "UNRECOGNIZED_FAILURE"]);
  });

  it("lets deterministic text win over transient text within one failure", () => {
    const advice = adviseRetry([
      { message: "AssertionError: expected status 200 but got ECONNREFUSED" },
    ]);

    expect(advice.failures[0]).toEqual({
      testId: null,
      kind: "deterministic",
      reasons: ["NETWORK_ERROR", "ASSERTION_FAILURE"],
    });
  });

  it("collects multiple codes from one message in canonical order", () => {
    const advice = adviseRetry([
      { message: "Error: getaddrinfo EAI_AGAIN host\nError: connect ECONNREFUSED" },
    ]);

    expect(advice.reasons).toEqual(["NETWORK_ERROR", "DNS_FAILURE"]);
  });

  describe("with history", () => {
    it("retries a known flaky test even without a textual signal", () => {
      const advice = adviseRetry(
        [{ testId: "flaky", message: "exit 1" }],
        runs("flaky", "ppfpppfppp"),
      );

      expect(advice.classification).toBe("transient");
      expect(advice.shouldRetry).toBe(true);
      expect(advice.reasons).toEqual(["KNOWN_FLAKY_TEST"]);
    });

    it("keeps deterministic text authoritative over a known flaky history", () => {
      const advice = adviseRetry(
        [{ testId: "flaky", message: "error TS2304: Cannot find name 'foo'." }],
        runs("flaky", "ppfppppppp"),
      );

      expect(advice.classification).toBe("deterministic");
      expect(advice.reasons).toEqual(["TYPECHECK_OR_LINT_ERROR", "KNOWN_FLAKY_TEST"]);
    });

    it("does not retry a test that also fails persistently on base", () => {
      const advice = adviseRetry(
        [{ testId: "broken", message: "ECONNREFUSED" }],
        runs("broken", "ffffffffff"),
      );

      expect(advice.classification).toBe("deterministic");
      expect(advice.shouldRetry).toBe(false);
      expect(advice.reasons).toEqual(["NETWORK_ERROR", "PERSISTENT_BASE_FAILURE"]);
    });

    it("treats an unexplained failure of a test that is stable on base as deterministic", () => {
      const advice = adviseRetry(
        [{ testId: "stable", message: "exit 1" }],
        runs("stable", "pppppppppp"),
      );

      expect(advice.classification).toBe("deterministic");
      expect(advice.reasons).toEqual(["STABLE_ON_BASE"]);
    });

    it("still retries a transient failure of a test that is stable on base", () => {
      const advice = adviseRetry(
        [{ testId: "stable", message: "Error: socket hang up" }],
        runs("stable", "ppppp"),
      );

      expect(advice.failures[0].kind).toBe("transient");
      expect(advice.shouldRetry).toBe(true);
      expect(advice.reasons).toEqual(["NETWORK_ERROR", "STABLE_ON_BASE"]);
    });

    it("ignores history for other tests and for failures without a testId", () => {
      const history = runs("other", "fpfpfp");
      const advice = adviseRetry(
        [{ testId: "mine", message: "exit 1" }, { message: "exit 1" }],
        history,
      );

      expect(advice.classification).toBe("unknown");
      expect(advice.failures.map((f) => f.reasons)).toEqual([
        ["UNRECOGNIZED_FAILURE"],
        ["UNRECOGNIZED_FAILURE"],
      ]);
    });
  });

  it("preserves input order in per-failure verdicts", () => {
    const advice = adviseRetry([
      { testId: "z", message: "ECONNRESET" },
      { testId: "a", message: "ETIMEDOUT" },
    ]);

    expect(advice.failures.map((f) => f.testId)).toEqual(["z", "a"]);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const failures: RetryFailure[] = [
      { testId: "b", message: "AssertionError" },
      { testId: "a", message: "ECONNRESET" },
    ];
    const history = runs("a", "pfpf");
    const failuresSnapshot = structuredClone(failures);
    const historySnapshot = structuredClone(history);

    const first = adviseRetry(failures, history);
    const second = adviseRetry(failures, history);

    expect(second).toEqual(first);
    expect(failures).toEqual(failuresSnapshot);
    expect(history).toEqual(historySnapshot);
  });

  it("rejects failures without a string message", () => {
    const invalid = [{ message: "ok" }, { testId: "x" }] as unknown as RetryFailure[];

    expect(() => adviseRetry(invalid)).toThrow(
      "Invalid failure at index 1: expected a string message",
    );
  });
});
