import { describe, expect, it } from "vitest";
import { evaluateCiTimeBudget } from "../src/budget.js";

describe("evaluateCiTimeBudget", () => {
  it("reports everything within budget for fast suites", () => {
    const result = evaluateCiTimeBudget(
      { "tests/b.test.ts": 200, "tests/a.test.ts": 300 },
      { totalMs: 1000, defaultSuiteMs: 500 },
    );

    expect(result).toEqual({
      suites: [
        {
          suite: "tests/a.test.ts",
          durationMs: 300,
          budgetMs: 500,
          overBudget: false,
          overByMs: 0,
          percentOverBudget: 0,
        },
        {
          suite: "tests/b.test.ts",
          durationMs: 200,
          budgetMs: 500,
          overBudget: false,
          overByMs: 0,
          percentOverBudget: 0,
        },
      ],
      total: {
        durationMs: 500,
        budgetMs: 1000,
        overBudget: false,
        overByMs: 0,
        percentOverBudget: 0,
      },
      regressions: [],
      withinBudget: true,
    });
  });

  it("flags suites over their per-suite budget with percent over", () => {
    const result = evaluateCiTimeBudget(
      { slow: 1500, fast: 100 },
      { totalMs: 10_000, perSuiteMs: { slow: 1000, fast: 1000 } },
    );

    expect(result.regressions).toEqual([
      {
        suite: "slow",
        durationMs: 1500,
        budgetMs: 1000,
        overBudget: true,
        overByMs: 500,
        percentOverBudget: 50,
      },
    ]);
    expect(result.total.overBudget).toBe(false);
    expect(result.withinBudget).toBe(false);
  });

  it("flags the total when the sum exceeds the total budget", () => {
    const result = evaluateCiTimeBudget(
      { a: 600, b: 650 },
      { totalMs: 1000 },
    );

    expect(result.total).toEqual({
      durationMs: 1250,
      budgetMs: 1000,
      overBudget: true,
      overByMs: 250,
      percentOverBudget: 25,
    });
    expect(result.regressions).toEqual([]);
    expect(result.withinBudget).toBe(false);
  });

  it("treats a duration exactly at budget as within budget", () => {
    const result = evaluateCiTimeBudget(
      { exact: 1000 },
      { totalMs: 1000, defaultSuiteMs: 1000 },
    );

    expect(result.suites[0].overBudget).toBe(false);
    expect(result.total.overBudget).toBe(false);
    expect(result.withinBudget).toBe(true);
  });

  it("prefers per-suite budgets over the default suite budget", () => {
    const result = evaluateCiTimeBudget(
      { custom: 800, fallback: 800 },
      { totalMs: 10_000, perSuiteMs: { custom: 1000 }, defaultSuiteMs: 500 },
    );

    expect(result.suites.map((suite) => [suite.suite, suite.budgetMs])).toEqual(
      [
        ["custom", 1000],
        ["fallback", 500],
      ],
    );
    expect(result.regressions.map((suite) => suite.suite)).toEqual([
      "fallback",
    ]);
  });

  it("never flags suites that have no applicable budget", () => {
    const result = evaluateCiTimeBudget(
      { unbudgeted: 99_999 },
      { totalMs: 100_000, perSuiteMs: { other: 10 } },
    );

    expect(result.suites[0]).toEqual({
      suite: "unbudgeted",
      durationMs: 99_999,
      budgetMs: null,
      overBudget: false,
      overByMs: 0,
      percentOverBudget: 0,
    });
    expect(result.withinBudget).toBe(true);
  });

  it("orders regressions slowest first, then by percent, then by name", () => {
    const result = evaluateCiTimeBudget(
      { c: 1500, a: 1500, big: 3000, pct: 750 },
      {
        totalMs: 100_000,
        perSuiteMs: { a: 1000, c: 1000, big: 1000, pct: 250 },
      },
    );

    expect(
      result.regressions.map((r) => [r.suite, r.overByMs, r.percentOverBudget]),
    ).toEqual([
      ["big", 2000, 200],
      ["pct", 500, 200],
      ["a", 500, 50],
      ["c", 500, 50],
    ]);
  });

  it("limits reported regressions with maxRegressions", () => {
    const durations = { a: 1100, b: 1200, c: 1300 };
    const limits = { totalMs: 100_000, defaultSuiteMs: 1000 };

    const top = evaluateCiTimeBudget(durations, { ...limits, maxRegressions: 2 });
    const none = evaluateCiTimeBudget(durations, {
      ...limits,
      maxRegressions: 0,
    });

    expect(top.regressions.map((r) => r.suite)).toEqual(["c", "b"]);
    expect(none.regressions).toEqual([]);
    expect(none.withinBudget).toBe(false);
    expect(none.suites.filter((s) => s.overBudget)).toHaveLength(3);
  });

  it("rounds percent over budget to two decimals", () => {
    const result = evaluateCiTimeBudget(
      { odd: 1000 },
      { totalMs: 300, defaultSuiteMs: 300 },
    );

    expect(result.suites[0].percentOverBudget).toBe(233.33);
    expect(result.total.percentOverBudget).toBe(233.33);
  });

  it("handles an empty set of suites", () => {
    expect(evaluateCiTimeBudget({}, { totalMs: 1 })).toEqual({
      suites: [],
      total: {
        durationMs: 0,
        budgetMs: 1,
        overBudget: false,
        overByMs: 0,
        percentOverBudget: 0,
      },
      regressions: [],
      withinBudget: true,
    });
  });

  it("accepts zero-duration suites", () => {
    const result = evaluateCiTimeBudget(
      { empty: 0 },
      { totalMs: 1, defaultSuiteMs: 1 },
    );

    expect(result.suites[0].durationMs).toBe(0);
    expect(result.withinBudget).toBe(true);
  });

  it("sorts suites by ascending code-unit order", () => {
    const result = evaluateCiTimeBudget(
      { b: 1, A: 1, a: 1, B: 1 },
      { totalMs: 100 },
    );

    expect(result.suites.map((s) => s.suite)).toEqual(["A", "B", "a", "b"]);
  });

  it("does not treat inherited properties as per-suite budgets", () => {
    const result = evaluateCiTimeBudget(
      { toString: 50 },
      { totalMs: 100, perSuiteMs: {}, defaultSuiteMs: 10 },
    );

    expect(result.suites[0].budgetMs).toBe(10);
    expect(result.regressions.map((r) => r.suite)).toEqual(["toString"]);
  });

  it.each([
    ["negative", -1],
    ["NaN", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
  ])("rejects a %s suite duration", (_label, duration) => {
    expect(() => evaluateCiTimeBudget({ bad: duration }, { totalMs: 1 })).toThrow(
      RangeError,
    );
  });

  it.each([
    ["zero total", { totalMs: 0 }],
    ["negative total", { totalMs: -5 }],
    ["NaN total", { totalMs: Number.NaN }],
    ["zero default", { totalMs: 1, defaultSuiteMs: 0 }],
    ["negative per-suite", { totalMs: 1, perSuiteMs: { a: -1 } }],
    ["fractional maxRegressions", { totalMs: 1, maxRegressions: 1.5 }],
    ["negative maxRegressions", { totalMs: 1, maxRegressions: -1 }],
  ])("rejects invalid limits: %s", (_label, limits) => {
    expect(() => evaluateCiTimeBudget({ a: 1 }, limits)).toThrow(RangeError);
  });

  it("does not mutate the durations or limits", () => {
    const durations = { b: 2000, a: 500 };
    const limits = {
      totalMs: 1000,
      perSuiteMs: { b: 1000 },
      defaultSuiteMs: 400,
      maxRegressions: 1,
    };
    const durationsSnapshot = structuredClone(durations);
    const limitsSnapshot = structuredClone(limits);

    evaluateCiTimeBudget(durations, limits);

    expect(durations).toEqual(durationsSnapshot);
    expect(limits).toEqual(limitsSnapshot);
  });

  it("is deterministic regardless of input key order", () => {
    const limits = { totalMs: 1000, defaultSuiteMs: 300 };

    const first = evaluateCiTimeBudget({ x: 400, y: 400, z: 100 }, limits);
    const second = evaluateCiTimeBudget({ z: 100, y: 400, x: 400 }, limits);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });
});
