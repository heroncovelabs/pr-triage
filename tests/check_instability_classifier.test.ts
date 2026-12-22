import { describe, expect, it } from "vitest";
import {
  buildInstabilityClassifier,
  classifyCheckInstability,
} from "../src/check_instability_classifier.js";
import type { CheckOutcome, CheckRunRecord } from "../src/check_instability_classifier.js";

/** One attempt per run, run numbers starting at 1, from a "PPF..." string. */
function series(check: string, pattern: string): CheckRunRecord[] {
  return [...pattern].map((c, i) => ({
    check,
    runNumber: i + 1,
    outcome: (c === "P" ? "pass" : "fail") as CheckOutcome,
  }));
}

function classifyOne(records: CheckRunRecord[], options = {}) {
  const results = classifyCheckInstability(records, options);
  expect(results).toHaveLength(1);
  return results[0];
}

describe("classifyCheckInstability", () => {
  it("returns an empty list for empty history", () => {
    expect(classifyCheckInstability([])).toEqual([]);
  });

  it("classifies a consistently passing check as deterministic-pass", () => {
    const result = classifyOne(series("lint", "PPPPP"));
    expect(result).toEqual({
      check: "lint",
      classification: "deterministic-pass",
      confidence: "medium",
      runs: 5,
      attempts: 5,
      passes: 5,
      fails: 0,
      transitions: 0,
      rerunFlips: 0,
      trailingStreak: 5,
      latestOutcome: "pass",
    });
  });

  it("gives high confidence once the streak reaches highConfidenceStreak", () => {
    expect(classifyOne(series("lint", "P".repeat(10))).confidence).toBe("high");
    expect(classifyOne(series("lint", "P".repeat(9))).confidence).toBe("medium");
    expect(classifyOne(series("lint", "PPPP"), { highConfidenceStreak: 4 }).confidence).toBe("high");
  });

  it("classifies a consistently failing check as deterministic-fail", () => {
    const result = classifyOne(series("build", "FFFF"));
    expect(result.classification).toBe("deterministic-fail");
    expect(result.fails).toBe(4);
    expect(result.latestOutcome).toBe("fail");
  });

  it("treats a single clean break as deterministic-fail, not flaky", () => {
    const result = classifyOne(series("unit", "PPPPPFFFF"));
    expect(result.classification).toBe("deterministic-fail");
    expect(result.transitions).toBe(1);
    expect(result.trailingStreak).toBe(4);
    expect(result.confidence).toBe("medium");
  });

  it("gives low confidence when a single transition happened very recently", () => {
    const result = classifyOne(series("unit", "FFFFFP"));
    expect(result.classification).toBe("deterministic-pass");
    expect(result.trailingStreak).toBe(1);
    expect(result.confidence).toBe("low");
  });

  it("classifies alternating outcomes as flaky using transition counts", () => {
    const medium = classifyOne(series("e2e", "PPFPPP"));
    expect(medium.classification).toBe("flaky");
    expect(medium.transitions).toBe(2);
    expect(medium.confidence).toBe("medium");

    const high = classifyOne(series("e2e", "PFPFP"));
    expect(high.classification).toBe("flaky");
    expect(high.transitions).toBe(4);
    expect(high.confidence).toBe("high");
  });

  it("respects a custom minTransitions threshold", () => {
    expect(classifyOne(series("e2e", "PPFPPP"), { minTransitions: 3 }).classification).toBe(
      "deterministic-pass",
    );
    expect(classifyOne(series("e2e", "PPPFFF"), { minTransitions: 1 }).classification).toBe("flaky");
  });

  it("flags a rerun that flips outcome as high-confidence flaky", () => {
    const records: CheckRunRecord[] = [
      { check: "e2e", runNumber: 1, outcome: "pass" },
      { check: "e2e", runNumber: 2, outcome: "pass" },
      { check: "e2e", runNumber: 3, attempt: 1, outcome: "fail" },
      { check: "e2e", runNumber: 3, attempt: 2, outcome: "pass" },
    ];
    const result = classifyOne(records);
    expect(result.classification).toBe("flaky");
    expect(result.confidence).toBe("high");
    expect(result.rerunFlips).toBe(1);
    expect(result.runs).toBe(3);
    expect(result.attempts).toBe(4);
  });

  it("does not count reruns with identical outcomes as flips", () => {
    const records: CheckRunRecord[] = [
      { check: "deploy", runNumber: 1, outcome: "fail" },
      { check: "deploy", runNumber: 1, attempt: 2, outcome: "fail" },
      { check: "deploy", runNumber: 2, outcome: "fail" },
      { check: "deploy", runNumber: 3, outcome: "fail" },
    ];
    const result = classifyOne(records);
    expect(result.classification).toBe("deterministic-fail");
    expect(result.rerunFlips).toBe(0);
  });

  it("classifies checks with fewer than minRuns runs as new", () => {
    const result = classifyOne(series("fresh", "PF"));
    expect(result.classification).toBe("new");
    expect(result.confidence).toBe("low");
    expect(classifyOne(series("fresh", "P"), { minRuns: 1 }).classification).toBe("deterministic-pass");
  });

  it("counts reruns as a single run toward minRuns", () => {
    const records: CheckRunRecord[] = [
      { check: "x", runNumber: 1, attempt: 1, outcome: "fail" },
      { check: "x", runNumber: 1, attempt: 2, outcome: "pass" },
      { check: "x", runNumber: 2, outcome: "pass" },
    ];
    expect(classifyOne(records).classification).toBe("new");
  });

  it("only considers the most recent rerunWindow runs", () => {
    const records = series("unit", "PFPFPFPPPP");
    expect(classifyOne(records).classification).toBe("flaky");
    const windowed = classifyOne(records, { rerunWindow: 4 });
    expect(windowed.classification).toBe("deterministic-pass");
    expect(windowed.runs).toBe(4);
    expect(windowed.transitions).toBe(0);
  });

  it("keeps all attempts of a run that falls inside the window", () => {
    const records: CheckRunRecord[] = [
      { check: "x", runNumber: 1, outcome: "fail" },
      { check: "x", runNumber: 2, outcome: "pass" },
      { check: "x", runNumber: 3, attempt: 1, outcome: "fail" },
      { check: "x", runNumber: 3, attempt: 2, outcome: "pass" },
      { check: "x", runNumber: 4, outcome: "pass" },
    ];
    const result = classifyOne(records, { rerunWindow: 2, minRuns: 2 });
    expect(result.runs).toBe(2);
    expect(result.attempts).toBe(3);
    expect(result.rerunFlips).toBe(1);
    expect(result.classification).toBe("flaky");
  });

  it("is independent of input order and sorts results by check name", () => {
    const records = [...series("zeta", "PPP"), ...series("alpha", "FFF"), ...series("mid", "PFPF")];
    const forward = classifyCheckInstability(records);
    const reversed = classifyCheckInstability([...records].reverse());
    expect(forward).toEqual(reversed);
    expect(forward.map((r) => [r.check, r.classification])).toEqual([
      ["alpha", "deterministic-fail"],
      ["mid", "flaky"],
      ["zeta", "deterministic-pass"],
    ]);
  });

  it("handles non-contiguous run numbers", () => {
    const records: CheckRunRecord[] = [
      { check: "x", runNumber: 100, outcome: "pass" },
      { check: "x", runNumber: 7, outcome: "pass" },
      { check: "x", runNumber: 42, outcome: "fail" },
    ];
    const result = classifyOne(records);
    expect(result.latestOutcome).toBe("pass");
    expect(result.transitions).toBe(2);
    expect(result.classification).toBe("flaky");
  });

  it("does not mutate the input history", () => {
    const records = series("x", "FPF");
    const snapshot = JSON.parse(JSON.stringify(records));
    classifyCheckInstability([...records].reverse());
    expect(records).toEqual(snapshot);
  });

  it("rejects duplicate records", () => {
    const records: CheckRunRecord[] = [
      { check: "x", runNumber: 1, outcome: "pass" },
      { check: "x", runNumber: 1, attempt: 1, outcome: "fail" },
    ];
    expect(() => classifyCheckInstability(records)).toThrow(/duplicate record/);
  });

  it("rejects malformed records", () => {
    expect(() => classifyCheckInstability([{ check: "", runNumber: 1, outcome: "pass" }])).toThrow(
      /check must be/,
    );
    expect(() => classifyCheckInstability([{ check: "x", runNumber: -1, outcome: "pass" }])).toThrow(
      RangeError,
    );
    expect(() => classifyCheckInstability([{ check: "x", runNumber: 1.5, outcome: "pass" }])).toThrow(
      RangeError,
    );
    expect(() =>
      classifyCheckInstability([{ check: "x", runNumber: 1, attempt: 0, outcome: "pass" }]),
    ).toThrow(RangeError);
    expect(() =>
      classifyCheckInstability([
        { check: "x", runNumber: 1, outcome: "skipped" as unknown as CheckOutcome },
      ]),
    ).toThrow(/outcome must be/);
  });
});

describe("buildInstabilityClassifier", () => {
  it("exposes resolved defaults and is reusable", () => {
    const classifier = buildInstabilityClassifier();
    expect(classifier.options).toEqual({
      rerunWindow: 20,
      minRuns: 3,
      minTransitions: 2,
      highConfidenceStreak: 10,
    });
    expect(Object.isFrozen(classifier.options)).toBe(true);
    const records = series("x", "PFPF");
    expect(classifier.classify(records)).toEqual(classifier.classify(records));
    expect(classifier.classify(records)).toEqual(classifyCheckInstability(records));
  });

  it("applies option overrides", () => {
    const classifier = buildInstabilityClassifier({ minRuns: 1, rerunWindow: 1 });
    const [result] = classifier.classify(series("x", "PFPFF"));
    expect(result.runs).toBe(1);
    expect(result.classification).toBe("deterministic-fail");
  });

  it.each([
    [{ rerunWindow: 0 }],
    [{ minRuns: 0 }],
    [{ minTransitions: 1.5 }],
    [{ highConfidenceStreak: Number.NaN }],
    [{ minRuns: 5, rerunWindow: 4 }],
  ])("rejects invalid options %j", (options) => {
    expect(() => buildInstabilityClassifier(options)).toThrow(RangeError);
  });
});
