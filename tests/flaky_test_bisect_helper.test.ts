import { describe, expect, it } from "vitest";
import { bisectFlakyTest } from "../src/flaky_test_bisect_helper.js";
import type { CommitOutcomes, TestOutcome } from "../src/flaky_test_bisect_helper.js";

function entry(commit: string, ...outcomes: TestOutcome[]): CommitOutcomes {
  return { commit, outcomes };
}

describe("bisectFlakyTest", () => {
  it("isolates the first bad commit directly after a clean commit", () => {
    const result = bisectFlakyTest([
      entry("a1", "pass", "pass"),
      entry("b2", "pass", "pass"),
      entry("c3", "pass", "fail", "pass", "fail"),
      entry("d4", "fail", "pass", "pass", "pass"),
    ]);
    expect(result).toEqual({
      status: "isolated",
      lastGoodCommit: "b2",
      firstBadCommit: "c3",
      suspectRange: ["c3"],
      failureRate: 0.375,
    });
  });

  it("widens the suspect range over untested and skipped commits", () => {
    const result = bisectFlakyTest([
      entry("a1", "pass"),
      entry("b2"),
      entry("c3", "skip", "skip"),
      entry("d4", "fail"),
    ]);
    expect(result.status).toBe("isolated");
    expect(result.lastGoodCommit).toBe("a1");
    expect(result.firstBadCommit).toBe("d4");
    expect(result.suspectRange).toEqual(["b2", "c3", "d4"]);
    expect(result.failureRate).toBe(1);
  });

  it("only trusts commits with at least minPasses clean passes", () => {
    const history = [
      entry("a1", "pass", "pass", "pass"),
      entry("b2", "pass"),
      entry("c3", "pass", "pass"),
      entry("d4", "pass", "fail", "pass"),
    ];
    expect(bisectFlakyTest(history).suspectRange).toEqual(["d4"]);

    const strict = bisectFlakyTest(history, { minPasses: 3 });
    expect(strict.lastGoodCommit).toBe("a1");
    expect(strict.suspectRange).toEqual(["b2", "c3", "d4"]);
  });

  it("ignores failures after the first bad commit when locating it", () => {
    const result = bisectFlakyTest([
      entry("a1", "pass"),
      entry("b2", "fail"),
      entry("c3", "pass", "pass"),
      entry("d4", "fail", "fail"),
    ]);
    expect(result.firstBadCommit).toBe("b2");
    expect(result.suspectRange).toEqual(["b2"]);
    expect(result.failureRate).toBe(0.6);
  });

  it("reports no_good_baseline when the first commit already fails", () => {
    const result = bisectFlakyTest([entry("a1", "fail", "pass"), entry("b2", "pass")]);
    expect(result).toEqual({
      status: "no_good_baseline",
      lastGoodCommit: null,
      firstBadCommit: "a1",
      suspectRange: ["a1"],
      failureRate: 0.3333,
    });
  });

  it("reports no_good_baseline when no earlier commit has enough passes", () => {
    const result = bisectFlakyTest([entry("a1", "skip"), entry("b2", "pass"), entry("c3", "fail")], {
      minPasses: 2,
    });
    expect(result.status).toBe("no_good_baseline");
    expect(result.suspectRange).toEqual(["a1", "b2", "c3"]);
  });

  it("reports no_failures when every run passes or is skipped", () => {
    expect(bisectFlakyTest([entry("a1", "pass"), entry("b2", "skip")])).toEqual({
      status: "no_failures",
      lastGoodCommit: null,
      firstBadCommit: null,
      suspectRange: [],
      failureRate: 0,
    });
  });

  it("handles an empty history", () => {
    expect(bisectFlakyTest([]).status).toBe("no_failures");
    expect(bisectFlakyTest([]).suspectRange).toEqual([]);
  });

  it("is deterministic and does not mutate its input", () => {
    const history = [entry("a1", "pass"), entry("b2", "pass", "fail")];
    const snapshot = JSON.parse(JSON.stringify(history));
    expect(bisectFlakyTest(history)).toEqual(bisectFlakyTest(history));
    expect(history).toEqual(snapshot);
  });

  it("rejects invalid input", () => {
    expect(() => bisectFlakyTest([entry("a1"), entry("a1")])).toThrow(/duplicate commit/);
    expect(() => bisectFlakyTest([entry(" ")])).toThrow(/non-empty/);
    expect(() =>
      bisectFlakyTest([{ commit: "a1", outcomes: ["boom" as TestOutcome] }]),
    ).toThrow(/invalid outcome/);
    expect(() => bisectFlakyTest([], { minPasses: 0 })).toThrow(RangeError);
    expect(() => bisectFlakyTest([], { minPasses: 1.5 })).toThrow(RangeError);
  });
});
