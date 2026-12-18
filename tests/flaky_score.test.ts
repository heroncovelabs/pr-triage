import { describe, expect, it } from "vitest";
import { MIN_RUNS_FOR_CLASSIFICATION, computeFlakeScore } from "../src/flaky_score.js";
import type { TestOutcome } from "../src/flaky_score.js";

describe("computeFlakeScore", () => {
  it("returns zeroed metrics and insufficient_data for an empty history", () => {
    expect(computeFlakeScore([])).toEqual({
      runs: 0,
      failures: 0,
      transitions: 0,
      transitionRate: 0,
      failureRate: 0,
      longestFailureStreak: 0,
      currentFailureStreak: 0,
      classification: "insufficient_data",
    });
  });

  it("handles a single run without dividing by zero", () => {
    expect(computeFlakeScore(["fail"])).toEqual({
      runs: 1,
      failures: 1,
      transitions: 0,
      transitionRate: 0,
      failureRate: 1,
      longestFailureStreak: 1,
      currentFailureStreak: 1,
      classification: "insufficient_data",
    });
  });

  it("reports insufficient_data below the minimum run count even when mixed", () => {
    expect(MIN_RUNS_FOR_CLASSIFICATION).toBe(3);
    const score = computeFlakeScore(["pass", "fail"]);

    expect(score.transitions).toBe(1);
    expect(score.transitionRate).toBe(1);
    expect(score.failureRate).toBe(0.5);
    expect(score.classification).toBe("insufficient_data");
  });

  it("classifies once the minimum run count is reached", () => {
    expect(computeFlakeScore(["pass", "pass", "pass"]).classification).toBe("stable_pass");
  });

  it("classifies an all-pass history as stable_pass", () => {
    expect(computeFlakeScore(["pass", "pass", "pass", "pass", "pass"])).toEqual({
      runs: 5,
      failures: 0,
      transitions: 0,
      transitionRate: 0,
      failureRate: 0,
      longestFailureStreak: 0,
      currentFailureStreak: 0,
      classification: "stable_pass",
    });
  });

  it("classifies an all-fail history as stable_fail", () => {
    expect(computeFlakeScore(["fail", "fail", "fail", "fail"])).toEqual({
      runs: 4,
      failures: 4,
      transitions: 0,
      transitionRate: 0,
      failureRate: 1,
      longestFailureStreak: 4,
      currentFailureStreak: 4,
      classification: "stable_fail",
    });
  });

  it("classifies an alternating history as flaky with maximal transition rate", () => {
    expect(computeFlakeScore(["pass", "fail", "pass", "fail", "pass"])).toEqual({
      runs: 5,
      failures: 2,
      transitions: 4,
      transitionRate: 1,
      failureRate: 0.4,
      longestFailureStreak: 1,
      currentFailureStreak: 0,
      classification: "flaky",
    });
  });

  it("classifies a single failure among passes as flaky", () => {
    const score = computeFlakeScore(["pass", "pass", "fail", "pass", "pass"]);

    expect(score.transitions).toBe(2);
    expect(score.transitionRate).toBe(0.5);
    expect(score.failureRate).toBe(0.2);
    expect(score.classification).toBe("flaky");
  });

  it("counts both pass->fail and fail->pass flips", () => {
    expect(computeFlakeScore(["pass", "fail", "fail", "pass"]).transitions).toBe(2);
    expect(computeFlakeScore(["fail", "pass", "pass", "fail"]).transitions).toBe(2);
    expect(computeFlakeScore(["pass", "pass", "fail", "fail"]).transitions).toBe(1);
  });

  it("tracks the longest failure streak separately from the current one", () => {
    const score = computeFlakeScore([
      "fail", "fail", "fail", "pass", "fail", "pass", "fail", "fail",
    ]);

    expect(score.longestFailureStreak).toBe(3);
    expect(score.currentFailureStreak).toBe(2);
    expect(score.failures).toBe(6);
    expect(score.transitions).toBe(4);
    expect(score.transitionRate).toBeCloseTo(4 / 7, 12);
    expect(score.failureRate).toBe(0.75);
  });

  it("resets the current failure streak after a trailing pass", () => {
    const score = computeFlakeScore(["fail", "fail", "pass"]);

    expect(score.longestFailureStreak).toBe(2);
    expect(score.currentFailureStreak).toBe(0);
  });

  it("detects a longest streak that occurs at the end of the history", () => {
    const score = computeFlakeScore(["pass", "fail", "pass", "fail", "fail", "fail"]);

    expect(score.longestFailureStreak).toBe(3);
    expect(score.currentFailureStreak).toBe(3);
  });

  it("is deterministic and does not mutate its input", () => {
    const input: TestOutcome[] = ["pass", "fail", "fail", "pass", "fail"];
    const snapshot = [...input];

    const first = computeFlakeScore(input);
    const second = computeFlakeScore(input);

    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it("accepts readonly arrays", () => {
    const input: readonly TestOutcome[] = Object.freeze(["pass", "pass", "pass"] as const);

    expect(computeFlakeScore(input).classification).toBe("stable_pass");
  });

  it("rejects outcomes other than pass or fail", () => {
    const invalid = ["pass", "skip", "fail"] as unknown as TestOutcome[];

    expect(() => computeFlakeScore(invalid)).toThrow(
      'Invalid outcome at index 1: expected "pass" or "fail", got "skip"',
    );
  });
});
