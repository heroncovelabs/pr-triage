import { describe, expect, it } from "vitest";
import { assessAgainstHistory } from "../src/history.js";
import type { FlakeAssessment, HistoryRun } from "../src/history.js";

function run(testId: string, passed: boolean, runId: string): HistoryRun {
  return { testId, passed, runId };
}

function historyFor(
  testId: string,
  outcomes: readonly boolean[],
): HistoryRun[] {
  return outcomes.map((passed, index) =>
    run(testId, passed, `${testId}-run-${index}`),
  );
}

function byTestId(
  results: readonly FlakeAssessment[],
): Map<string, FlakeAssessment> {
  return new Map(results.map((result) => [result.testId, result]));
}

describe("assessAgainstHistory", () => {
  it("returns an empty array when there are no failing tests", () => {
    const baseRuns = [run("tests/a.test.ts", false, "base-1")];

    expect(assessAgainstHistory([], baseRuns)).toEqual([]);
  });

  it("classifies a failing test with no base history as a new regression", () => {
    expect(assessAgainstHistory(["tests/new.test.ts"], [])).toEqual([
      {
        testId: "tests/new.test.ts",
        verdict: "new_regression",
        baseFailRate: 0,
        sampleSize: 0,
      },
    ]);
  });

  it("ignores base runs that belong to other tests", () => {
    const baseRuns = [
      run("tests/other.test.ts", false, "base-1"),
      run("tests/other.test.ts", false, "base-2"),
    ];

    expect(assessAgainstHistory(["tests/target.test.ts"], baseRuns)).toEqual([
      {
        testId: "tests/target.test.ts",
        verdict: "new_regression",
        baseFailRate: 0,
        sampleSize: 0,
      },
    ]);
  });

  it("classifies occasional base failures as a known flake", () => {
    const baseRuns = historyFor("tests/flaky.test.ts", [
      false,
      ...Array<boolean>(19).fill(true),
    ]);

    const [result] = assessAgainstHistory(["tests/flaky.test.ts"], baseRuns);

    expect(result.verdict).toBe("known_flake");
    expect(result.baseFailRate).toBe(0.05);
    expect(result.sampleSize).toBe(20);
  });

  it("classifies frequent base failures as a persistent base failure", () => {
    const baseRuns = historyFor("tests/broken.test.ts", [
      ...Array<boolean>(9).fill(false),
      true,
    ]);

    const [result] = assessAgainstHistory(["tests/broken.test.ts"], baseRuns);

    expect(result.verdict).toBe("persistent_base_failure");
    expect(result.baseFailRate).toBe(0.9);
    expect(result.sampleSize).toBe(10);
  });

  it("prefers persistent_base_failure when both thresholds match", () => {
    const baseRuns = historyFor("tests/broken.test.ts", [
      ...Array<boolean>(19).fill(false),
      true,
    ]);

    const [result] = assessAgainstHistory(["tests/broken.test.ts"], baseRuns, {
      flakeThreshold: 0.05,
      persistentThreshold: 0.9,
    });

    expect(result.verdict).toBe("persistent_base_failure");
  });

  it("computes mixed pass/fail rates independently per test", () => {
    const baseRuns = [
      ...historyFor("alpha", [false, true, true, true]),
      ...historyFor("beta", [true, true]),
      ...historyFor("gamma", [false, false, false, true]),
    ];

    const results = assessAgainstHistory(
      ["gamma", "alpha", "beta"],
      baseRuns,
    );

    expect(results).toEqual([
      {
        testId: "alpha",
        verdict: "known_flake",
        baseFailRate: 0.25,
        sampleSize: 4,
      },
      {
        testId: "beta",
        verdict: "new_regression",
        baseFailRate: 0,
        sampleSize: 2,
      },
      {
        testId: "gamma",
        verdict: "known_flake",
        baseFailRate: 0.75,
        sampleSize: 4,
      },
    ]);
  });

  it("treats a fail rate exactly at a custom flake threshold as a flake", () => {
    const baseRuns = historyFor("tests/edge.test.ts", [false, true, true, true]);

    const atThreshold = assessAgainstHistory(["tests/edge.test.ts"], baseRuns, {
      flakeThreshold: 0.25,
    });
    const belowThreshold = assessAgainstHistory(
      ["tests/edge.test.ts"],
      baseRuns,
      { flakeThreshold: 0.26 },
    );

    expect(atThreshold[0].verdict).toBe("known_flake");
    expect(belowThreshold[0].verdict).toBe("new_regression");
  });

  it("applies custom persistent thresholds", () => {
    const baseRuns = historyFor("tests/edge.test.ts", [false, true, true, true]);

    const [result] = assessAgainstHistory(["tests/edge.test.ts"], baseRuns, {
      persistentThreshold: 0.25,
    });

    expect(result.verdict).toBe("persistent_base_failure");
    expect(result.baseFailRate).toBe(0.25);
  });

  it("respects an explicit zero flake threshold", () => {
    const baseRuns = historyFor("tests/stable.test.ts", [true, true, true]);

    const [result] = assessAgainstHistory(["tests/stable.test.ts"], baseRuns, {
      flakeThreshold: 0,
    });

    expect(result.verdict).toBe("known_flake");
    expect(result.baseFailRate).toBe(0);
    expect(result.sampleSize).toBe(3);
  });

  it("respects an explicit zero persistent threshold", () => {
    const baseRuns = historyFor("tests/stable.test.ts", [true, true]);

    const [result] = assessAgainstHistory(["tests/stable.test.ts"], baseRuns, {
      persistentThreshold: 0,
    });

    expect(result.verdict).toBe("persistent_base_failure");
  });

  it("deduplicates repeated failing test ids", () => {
    const results = assessAgainstHistory(
      ["tests/b.test.ts", "tests/a.test.ts", "tests/b.test.ts"],
      [],
    );

    expect(results.map((result) => result.testId)).toEqual([
      "tests/a.test.ts",
      "tests/b.test.ts",
    ]);
  });

  it("sorts results by ascending code-unit order", () => {
    const results = assessAgainstHistory(
      ["b", "A", "a", "B", "ä", "á"],
      [],
    );

    expect(results.map((result) => result.testId)).toEqual([
      "A",
      "B",
      "a",
      "b",
      "á",
      "ä",
    ]);
  });

  it("keeps test ids exactly as supplied", () => {
    const results = assessAgainstHistory(["", " padded "], []);
    const byId = byTestId(results);

    expect(results.map((result) => result.testId)).toEqual(["", " padded "]);
    expect(byId.get("")?.sampleSize).toBe(0);
    expect(byId.get(" padded ")?.verdict).toBe("new_regression");
  });

  it("does not mutate the failing ids, base runs, or options", () => {
    const failingTestIds = ["tests/b.test.ts", "tests/a.test.ts"];
    const baseRuns = [
      run("tests/a.test.ts", false, "base-1"),
      run("tests/b.test.ts", true, "base-2"),
    ];
    const options = { flakeThreshold: 0.1, persistentThreshold: 0.8 };
    const failingSnapshot = [...failingTestIds];
    const baseSnapshot = baseRuns.map((entry) => ({ ...entry }));
    const optionsSnapshot = { ...options };

    assessAgainstHistory(failingTestIds, baseRuns, options);

    expect(failingTestIds).toEqual(failingSnapshot);
    expect(baseRuns).toEqual(baseSnapshot);
    expect(options).toEqual(optionsSnapshot);
  });

  it("is deterministic across repeated calls", () => {
    const baseRuns = historyFor("tests/flaky.test.ts", [false, true, true]);

    const first = assessAgainstHistory(["tests/flaky.test.ts"], baseRuns);
    const second = assessAgainstHistory(["tests/flaky.test.ts"], baseRuns);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });
});