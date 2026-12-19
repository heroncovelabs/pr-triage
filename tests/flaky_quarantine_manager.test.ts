import { describe, expect, it } from "vitest";
import {
  DEFAULT_STALE_AFTER_MS,
  applyQuarantineFilter,
  evaluateQuarantineState,
  isGithubIssueUrl,
} from "../src/flaky_quarantine_manager.js";
import type {
  QuarantineOutcome,
  QuarantineRecord,
  QuarantineRun,
} from "../src/flaky_quarantine_manager.js";

const HOUR = 60 * 60 * 1000;
const NOW = 1_000 * HOUR;
const ISSUE = "https://github.com/acme/widgets/issues/42";

/** One run per hour, ending one hour before NOW. */
function buildRuns(testId: string, outcomes: readonly QuarantineOutcome[]): QuarantineRun[] {
  return outcomes.map((outcome, i) => ({
    runId: `run-${String(i + 1).padStart(3, "0")}`,
    testId,
    outcome,
    timestamp: NOW - (outcomes.length - i) * HOUR,
  }));
}

function decisionFor(state: ReturnType<typeof evaluateQuarantineState>, testId: string) {
  const decision = state.decisions.find((d) => d.testId === testId);
  if (decision === undefined) throw new Error(`no decision for ${testId}`);
  return decision;
}

describe("isGithubIssueUrl", () => {
  it("accepts GitHub issue links only", () => {
    expect(isGithubIssueUrl(ISSUE)).toBe(true);
    expect(isGithubIssueUrl("https://github.com/my-org/repo.js/issues/7")).toBe(true);
    expect(isGithubIssueUrl(undefined)).toBe(false);
    expect(isGithubIssueUrl("")).toBe(false);
    expect(isGithubIssueUrl("http://github.com/acme/widgets/issues/42")).toBe(false);
    expect(isGithubIssueUrl("https://github.com/acme/widgets/pull/42")).toBe(false);
    expect(isGithubIssueUrl("https://github.com/acme/widgets/issues/0")).toBe(false);
    expect(isGithubIssueUrl("https://gitlab.com/acme/widgets/issues/42")).toBe(false);
    expect(isGithubIssueUrl(`${ISSUE}#comment`)).toBe(false);
  });
});

describe("evaluateQuarantineState: auto-quarantine", () => {
  it("leaves a stable test healthy", () => {
    const state = evaluateQuarantineState({ runs: buildRuns("a", ["pass", "pass", "pass"]), now: NOW });
    expect(state.decisions).toEqual([
      {
        testId: "a",
        status: "healthy",
        quarantined: false,
        since: null,
        issueUrl: null,
        recentFailures: 0,
        consecutivePasses: 3,
      },
    ]);
  });

  it("flags a flaky test reaching the failure threshold, pending an issue link", () => {
    const runs = buildRuns("a", ["fail", "pass", "fail", "pass", "fail", "pass"]);
    expect(decisionFor(evaluateQuarantineState({ runs, now: NOW }), "a")).toEqual({
      testId: "a",
      status: "needs_issue",
      quarantined: false,
      since: NOW,
      issueUrl: null,
      recentFailures: 3,
      consecutivePasses: 1,
    });
  });

  it("quarantines immediately when issue links are not required", () => {
    const runs = buildRuns("a", ["fail", "pass", "fail", "pass", "fail"]);
    const decision = decisionFor(
      evaluateQuarantineState({ runs, now: NOW, policy: { requireIssueLink: false } }),
      "a",
    );
    expect(decision.status).toBe("quarantined");
    expect(decision.quarantined).toBe(true);
    expect(decision.since).toBe(NOW);
  });

  it("applies the failure threshold inclusively", () => {
    const runs = buildRuns("a", ["fail", "pass", "fail", "pass"]);
    const policy = { requireIssueLink: false };
    expect(decisionFor(evaluateQuarantineState({ runs, now: NOW, policy }), "a").status).toBe("healthy");
    expect(
      decisionFor(evaluateQuarantineState({ runs, now: NOW, policy: { ...policy, quarantineFailures: 2 } }), "a")
        .status,
    ).toBe("quarantined");
  });

  it("does not quarantine a test that never passes in the window", () => {
    const runs = buildRuns("a", ["pass", "fail", "fail", "fail", "fail"]);
    const decision = decisionFor(
      evaluateQuarantineState({ runs, now: NOW, policy: { windowSize: 4, requireIssueLink: false } }),
      "a",
    );
    expect(decision.status).toBe("healthy");
    expect(decision.recentFailures).toBe(4);
  });

  it("only counts failures within the most recent windowSize runs", () => {
    const runs = buildRuns("a", ["fail", "fail", "fail", "pass", "pass", "fail", "pass"]);
    const policy = { requireIssueLink: false };
    expect(decisionFor(evaluateQuarantineState({ runs, now: NOW, policy }), "a").status).toBe("quarantined");
    const windowed = decisionFor(
      evaluateQuarantineState({ runs, now: NOW, policy: { ...policy, windowSize: 4 } }),
      "a",
    );
    expect(windowed.status).toBe("healthy");
    expect(windowed.recentFailures).toBe(1);
  });

  it("orders runs by timestamp, then runId, regardless of input order", () => {
    const runs: QuarantineRun[] = [
      { runId: "b", testId: "a", outcome: "pass", timestamp: 2 },
      { runId: "c", testId: "a", outcome: "fail", timestamp: 3 },
      { runId: "a", testId: "a", outcome: "pass", timestamp: 2 },
      { runId: "z", testId: "a", outcome: "fail", timestamp: 1 },
    ];
    const decision = decisionFor(
      evaluateQuarantineState({ runs, now: NOW, policy: { windowSize: 2, quarantineFailures: 1 } }),
      "a",
    );
    expect(decision.recentFailures).toBe(1);
    expect(decision.consecutivePasses).toBe(0);
  });
});

describe("evaluateQuarantineState: existing quarantines", () => {
  const since = NOW - 10 * HOUR;

  it("keeps a linked quarantine active", () => {
    const runs = buildRuns("a", ["fail", "pass", "fail", "pass"]);
    const records: QuarantineRecord[] = [{ testId: "a", since, issueUrl: ISSUE }];
    expect(decisionFor(evaluateQuarantineState({ runs, records, now: NOW }), "a")).toEqual({
      testId: "a",
      status: "quarantined",
      quarantined: true,
      since,
      issueUrl: ISSUE,
      recentFailures: 2,
      consecutivePasses: 1,
    });
  });

  it("requires a valid GitHub issue link for a quarantine to take effect", () => {
    const runs = buildRuns("a", ["fail", "pass"]);
    const missing = evaluateQuarantineState({ runs, records: [{ testId: "a", since }], now: NOW });
    const invalid = evaluateQuarantineState({
      runs,
      records: [{ testId: "a", since, issueUrl: "https://example.com/bug/1" }],
      now: NOW,
    });
    expect(decisionFor(missing, "a")).toMatchObject({ status: "needs_issue", quarantined: false, issueUrl: null });
    expect(decisionFor(invalid, "a")).toMatchObject({
      status: "needs_issue",
      quarantined: false,
      issueUrl: "https://example.com/bug/1",
    });

    const relaxed = evaluateQuarantineState({
      runs,
      records: [{ testId: "a", since }],
      now: NOW,
      policy: { requireIssueLink: false },
    });
    expect(decisionFor(relaxed, "a").status).toBe("quarantined");
  });

  it("graduates after enough consecutive passes since quarantine", () => {
    const runs = buildRuns("a", ["fail", "pass", "pass", "pass", "pass", "pass"]);
    const records: QuarantineRecord[] = [{ testId: "a", since, issueUrl: ISSUE }];
    const decision = decisionFor(evaluateQuarantineState({ runs, records, now: NOW }), "a");
    expect(decision).toMatchObject({ status: "graduated", quarantined: false, consecutivePasses: 5 });

    const stricter = evaluateQuarantineState({ runs, records, now: NOW, policy: { graduationPasses: 6 } });
    expect(decisionFor(stricter, "a").status).toBe("quarantined");
  });

  it("ignores passes recorded before the quarantine started", () => {
    const runs = buildRuns("a", ["pass", "pass", "pass", "pass", "pass", "pass"]);
    const records: QuarantineRecord[] = [{ testId: "a", since: NOW - 2 * HOUR, issueUrl: ISSUE }];
    const decision = decisionFor(evaluateQuarantineState({ runs, records, now: NOW }), "a");
    expect(decision.consecutivePasses).toBe(2);
    expect(decision.status).toBe("quarantined");
  });

  it("resets the graduation streak on a failure", () => {
    const runs = buildRuns("a", ["pass", "pass", "pass", "pass", "fail", "pass"]);
    const records: QuarantineRecord[] = [{ testId: "a", since, issueUrl: ISSUE }];
    const decision = decisionFor(evaluateQuarantineState({ runs, records, now: NOW }), "a");
    expect(decision.consecutivePasses).toBe(1);
    expect(decision.status).toBe("quarantined");
  });

  it("expires a quarantine at the stale window boundary", () => {
    const records = (age: number): QuarantineRecord[] => [{ testId: "a", since: NOW - age, issueUrl: ISSUE }];
    const runs = buildRuns("a", ["fail"]);
    expect(
      decisionFor(evaluateQuarantineState({ runs, records: records(DEFAULT_STALE_AFTER_MS - 1), now: NOW }), "a")
        .status,
    ).toBe("quarantined");
    expect(
      decisionFor(evaluateQuarantineState({ runs, records: records(DEFAULT_STALE_AFTER_MS), now: NOW }), "a"),
    ).toMatchObject({ status: "expired", quarantined: false });
    expect(
      decisionFor(
        evaluateQuarantineState({ runs, records: records(3 * HOUR), now: NOW, policy: { staleAfterMs: 2 * HOUR } }),
        "a",
      ).status,
    ).toBe("expired");
  });

  it("prefers graduation over expiry, and expiry over a missing issue link", () => {
    const old = NOW - DEFAULT_STALE_AFTER_MS - HOUR;
    const passing = buildRuns("a", ["pass", "pass", "pass", "pass", "pass"]);
    expect(
      decisionFor(evaluateQuarantineState({ runs: passing, records: [{ testId: "a", since: old }], now: NOW }), "a")
        .status,
    ).toBe("graduated");
    expect(
      decisionFor(evaluateQuarantineState({ runs: [], records: [{ testId: "b", since: old }], now: NOW }), "b")
        .status,
    ).toBe("expired");
  });

  it("evaluates quarantined tests that have no run history", () => {
    const state = evaluateQuarantineState({ runs: [], records: [{ testId: "a", since, issueUrl: ISSUE }], now: NOW });
    expect(state.decisions).toEqual([
      {
        testId: "a",
        status: "quarantined",
        quarantined: true,
        since,
        issueUrl: ISSUE,
        recentFailures: 0,
        consecutivePasses: 0,
      },
    ]);
  });
});

describe("evaluateQuarantineState: determinism and validation", () => {
  it("returns no decisions for empty input", () => {
    expect(evaluateQuarantineState({ runs: [], now: NOW })).toEqual({ decisions: [] });
  });

  it("sorts decisions by testId and does not mutate inputs", () => {
    const runs = [...buildRuns("zeta", ["pass"]), ...buildRuns("alpha", ["fail", "pass"]).reverse()];
    const records: QuarantineRecord[] = [{ testId: "mid", since: NOW - HOUR, issueUrl: ISSUE }];
    const runsSnapshot = structuredClone(runs);
    const recordsSnapshot = structuredClone(records);

    const first = evaluateQuarantineState({ runs, records, now: NOW });
    const second = evaluateQuarantineState({ runs, records, now: NOW });

    expect(first.decisions.map((d) => d.testId)).toEqual(["alpha", "mid", "zeta"]);
    expect(second).toEqual(first);
    expect(runs).toEqual(runsSnapshot);
    expect(records).toEqual(recordsSnapshot);
  });

  it("rejects invalid policy values", () => {
    const evaluate = (policy: object) => () => evaluateQuarantineState({ runs: [], now: NOW, policy });
    expect(evaluate({ quarantineFailures: 0 })).toThrow("quarantineFailures must be a positive integer, got 0");
    expect(evaluate({ windowSize: 1.5 })).toThrow("windowSize must be a positive integer, got 1.5");
    expect(evaluate({ graduationPasses: -1 })).toThrow("graduationPasses must be a positive integer, got -1");
    expect(evaluate({ staleAfterMs: 0 })).toThrow("staleAfterMs must be a positive finite number, got 0");
    expect(evaluate({ staleAfterMs: Infinity })).toThrow(
      "staleAfterMs must be a positive finite number, got Infinity",
    );
    expect(() => evaluateQuarantineState({ runs: [], now: Number.NaN })).toThrow(
      "now must be a finite number, got NaN",
    );
  });

  it("rejects invalid runs and records", () => {
    const run: QuarantineRun = { runId: "r1", testId: "a", outcome: "pass", timestamp: 1 };
    expect(() => evaluateQuarantineState({ runs: [{ ...run, runId: "" }], now: NOW })).toThrow(
      "runId must be a non-empty string",
    );
    expect(() => evaluateQuarantineState({ runs: [{ ...run, testId: "" }], now: NOW })).toThrow(
      "testId must be a non-empty string",
    );
    expect(() =>
      evaluateQuarantineState({ runs: [{ ...run, outcome: "skip" as QuarantineOutcome }], now: NOW }),
    ).toThrow('Invalid outcome for test "a": expected "pass" or "fail", got "skip"');
    expect(() => evaluateQuarantineState({ runs: [{ ...run, timestamp: Number.NaN }], now: NOW })).toThrow(
      'timestamp of run "r1" must be a finite number, got NaN',
    );
    expect(() =>
      evaluateQuarantineState({
        runs: [],
        records: [
          { testId: "a", since: 1, issueUrl: ISSUE },
          { testId: "a", since: 2, issueUrl: ISSUE },
        ],
        now: NOW,
      }),
    ).toThrow('Duplicate quarantine record for test "a"');
    expect(() =>
      evaluateQuarantineState({ runs: [], records: [{ testId: "a", since: Number.NaN }], now: NOW }),
    ).toThrow('since of quarantined test "a" must be a finite number, got NaN');
  });
});

describe("applyQuarantineFilter", () => {
  const state = evaluateQuarantineState({
    runs: [],
    records: [
      { testId: "flaky", since: NOW - HOUR, issueUrl: ISSUE },
      { testId: "unlinked", since: NOW - HOUR },
      { testId: "stale", since: NOW - DEFAULT_STALE_AFTER_MS, issueUrl: ISSUE },
    ],
    now: NOW,
  });

  it("suppresses only actively quarantined failures, sorted and deduplicated", () => {
    expect(applyQuarantineFilter(["real", "unlinked", "flaky", "stale", "flaky"], state)).toEqual({
      blocking: ["real", "stale", "unlinked"],
      suppressed: ["flaky"],
    });
  });

  it("returns empty lists when nothing is failing", () => {
    expect(applyQuarantineFilter([], state)).toEqual({ blocking: [], suppressed: [] });
  });

  it("blocks every failure when nothing is quarantined", () => {
    expect(applyQuarantineFilter(["b", "a"], { decisions: [] })).toEqual({
      blocking: ["a", "b"],
      suppressed: [],
    });
  });

  it("does not mutate its inputs", () => {
    const failing = ["flaky", "real"];
    const snapshot = structuredClone(state);
    applyQuarantineFilter(failing, state);
    expect(failing).toEqual(["flaky", "real"]);
    expect(state).toEqual(snapshot);
  });
});
