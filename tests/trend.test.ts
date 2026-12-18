import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOLERANCE,
  DEFAULT_TOP_N,
  DEFAULT_WINDOW,
  computeFailureTrend,
} from "../src/trend.js";
import type { TrendRun } from "../src/trend.js";

function ok(runId: string): TrendRun {
  return { runId, failingTests: [] };
}

function bad(runId: string, ...failingTests: string[]): TrendRun {
  return { runId, failingTests };
}

describe("computeFailureTrend", () => {
  it("returns an empty, stable report when there are no runs", () => {
    expect(computeFailureTrend([])).toEqual({
      totalRuns: 0,
      overallPassRate: 0,
      rollingPassRates: [],
      recentPassRate: 0,
      previousPassRate: null,
      direction: "stable",
      topFailingTests: [],
    });
  });

  it("exposes the documented defaults", () => {
    expect(DEFAULT_WINDOW).toBe(5);
    expect(DEFAULT_TOP_N).toBe(5);
    expect(DEFAULT_TOLERANCE).toBe(0.05);
  });

  it("handles a single failing run", () => {
    expect(computeFailureTrend([bad("r1", "a")])).toEqual({
      totalRuns: 1,
      overallPassRate: 0,
      rollingPassRates: [0],
      recentPassRate: 0,
      previousPassRate: null,
      direction: "stable",
      topFailingTests: [{ testId: "a", failures: 1 }],
    });
  });

  it("computes rolling pass rates over a partial then full window", () => {
    const report = computeFailureTrend(
      [ok("1"), bad("2", "a"), ok("3"), ok("4"), bad("5", "b")],
      { window: 3 },
    );

    expect(report.rollingPassRates).toEqual([1, 0.5, 2 / 3, 2 / 3, 2 / 3]);
    expect(report.overallPassRate).toBe(0.6);
  });

  it("uses a window of one as the per-run outcome", () => {
    const report = computeFailureTrend([ok("1"), bad("2", "a"), ok("3")], { window: 1 });

    expect(report.rollingPassRates).toEqual([1, 0, 1]);
    expect(report.recentPassRate).toBe(1);
    expect(report.previousPassRate).toBe(0);
    expect(report.direction).toBe("improving");
  });

  it("reports improving when the recent window passes more often", () => {
    const report = computeFailureTrend(
      [bad("1", "a"), bad("2", "a"), ok("3"), ok("4"), ok("5"), ok("6")],
      { window: 3 },
    );

    expect(report.previousPassRate).toBe(1 / 3);
    expect(report.recentPassRate).toBe(1);
    expect(report.direction).toBe("improving");
  });

  it("reports degrading when the recent window passes less often", () => {
    const report = computeFailureTrend(
      [ok("1"), ok("2"), ok("3"), ok("4"), bad("5", "a"), bad("6", "b")],
      { window: 3 },
    );

    expect(report.previousPassRate).toBe(1);
    expect(report.recentPassRate).toBe(1 / 3);
    expect(report.direction).toBe("degrading");
  });

  it("reports stable when both windows have the same pass rate", () => {
    const report = computeFailureTrend(
      [ok("1"), bad("2", "a"), bad("3", "a"), ok("4")],
      { window: 2 },
    );

    expect(report.previousPassRate).toBe(0.5);
    expect(report.recentPassRate).toBe(0.5);
    expect(report.direction).toBe("stable");
  });

  it("treats changes within the tolerance as stable", () => {
    const runs = [ok("1"), bad("2", "a"), ok("3"), ok("4")];

    expect(computeFailureTrend(runs, { window: 2 }).direction).toBe("improving");
    expect(computeFailureTrend(runs, { window: 2, tolerance: 0.6 }).direction).toBe("stable");
  });

  it("compares against a partial previous window when history is short", () => {
    const report = computeFailureTrend(
      [bad("1", "a"), ok("2"), ok("3"), ok("4")],
      { window: 3 },
    );

    expect(report.previousPassRate).toBe(0);
    expect(report.recentPassRate).toBe(1);
    expect(report.direction).toBe("improving");
  });

  it("reports stable when there is no previous window to compare", () => {
    const report = computeFailureTrend([bad("1", "a"), ok("2")], { window: 5 });

    expect(report.previousPassRate).toBeNull();
    expect(report.recentPassRate).toBe(0.5);
    expect(report.direction).toBe("stable");
  });

  it("ranks failing tests by failure count then by testId", () => {
    const report = computeFailureTrend([
      bad("1", "zeta", "beta"),
      bad("2", "zeta", "alpha"),
      bad("3", "beta"),
      bad("4", "gamma"),
    ]);

    expect(report.topFailingTests).toEqual([
      { testId: "beta", failures: 2 },
      { testId: "zeta", failures: 2 },
      { testId: "alpha", failures: 1 },
      { testId: "gamma", failures: 1 },
    ]);
  });

  it("counts a test at most once per run", () => {
    const report = computeFailureTrend([bad("1", "a", "a", "a"), bad("2", "b")]);

    expect(report.topFailingTests).toEqual([
      { testId: "a", failures: 1 },
      { testId: "b", failures: 1 },
    ]);
  });

  it("limits the failing test list to topN", () => {
    const runs = [bad("1", "e", "d", "c", "b", "a", "f")];

    expect(computeFailureTrend(runs).topFailingTests.map((t) => t.testId)).toEqual([
      "a", "b", "c", "d", "e",
    ]);
    expect(computeFailureTrend(runs, { topN: 2 }).topFailingTests).toEqual([
      { testId: "a", failures: 1 },
      { testId: "b", failures: 1 },
    ]);
  });

  it("returns no failing tests when every run passes", () => {
    const report = computeFailureTrend([ok("1"), ok("2"), ok("3")]);

    expect(report.overallPassRate).toBe(1);
    expect(report.rollingPassRates).toEqual([1, 1, 1]);
    expect(report.topFailingTests).toEqual([]);
    expect(report.direction).toBe("stable");
  });

  it("is deterministic and does not mutate its input", () => {
    const runs: TrendRun[] = [bad("1", "b", "a"), ok("2"), bad("3", "a")];
    const snapshot = JSON.parse(JSON.stringify(runs));

    const first = computeFailureTrend(runs, { window: 2 });
    const second = computeFailureTrend(runs, { window: 2 });

    expect(second).toEqual(first);
    expect(runs).toEqual(snapshot);
  });

  it("accepts frozen readonly input", () => {
    const runs: readonly TrendRun[] = Object.freeze([
      Object.freeze({ runId: "1", failingTests: Object.freeze(["a"]) }),
      Object.freeze({ runId: "2", failingTests: Object.freeze([]) }),
    ]);

    expect(computeFailureTrend(runs, { window: 1 }).direction).toBe("improving");
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects an invalid window of %s", (window) => {
    expect(() => computeFailureTrend([], { window })).toThrow(RangeError);
  });

  it.each([0, -2, 2.5])("rejects an invalid topN of %s", (topN) => {
    expect(() => computeFailureTrend([], { topN })).toThrow("topN must be a positive integer");
  });

  it.each([-0.1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects an invalid tolerance of %s",
    (tolerance) => {
      expect(() => computeFailureTrend([], { tolerance })).toThrow(
        "tolerance must be a non-negative number",
      );
    },
  );
});
