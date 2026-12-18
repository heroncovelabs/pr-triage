import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_RUNS,
  appendRun,
  classifyFailures,
  parseHistoryJsonl,
  serializeHistoryJsonl,
} from "../src/flaky_test_history.js";
import type { TestHistoryRecord, TestOutcome, TestRunResult } from "../src/flaky_test_history.js";

function buildHistory(testId: string, outcomes: readonly TestOutcome[]): TestHistoryRecord[] {
  return outcomes.map((outcome, i) => ({ runId: `run-${i + 1}`, testId, outcome }));
}

describe("parseHistoryJsonl", () => {
  it("parses records and ignores blank lines and CRLF endings", () => {
    const text =
      '{"runId":"r1","testId":"a","outcome":"pass"}\r\n\n   \n' +
      '{"outcome":"fail","testId":"b","runId":"r1","extra":true}\n';

    expect(parseHistoryJsonl(text)).toEqual([
      { runId: "r1", testId: "a", outcome: "pass" },
      { runId: "r1", testId: "b", outcome: "fail" },
    ]);
  });

  it("returns an empty history for empty input", () => {
    expect(parseHistoryJsonl("")).toEqual([]);
    expect(parseHistoryJsonl("\n\n")).toEqual([]);
  });

  it("reports the line number of malformed JSON", () => {
    const text = '{"runId":"r1","testId":"a","outcome":"pass"}\n{oops\n';
    expect(() => parseHistoryJsonl(text)).toThrow("Line 2: invalid JSON");
  });

  it("rejects non-object lines and invalid fields", () => {
    expect(() => parseHistoryJsonl("[1]")).toThrow("Line 1: expected a JSON object");
    expect(() => parseHistoryJsonl("null")).toThrow("Line 1: expected a JSON object");
    expect(() => parseHistoryJsonl('{"runId":"","testId":"a","outcome":"pass"}')).toThrow(
      'Line 1: "runId" must be a non-empty string',
    );
    expect(() => parseHistoryJsonl('{"runId":"r","testId":3,"outcome":"pass"}')).toThrow(
      'Line 1: "testId" must be a non-empty string',
    );
    expect(() => parseHistoryJsonl('{"runId":"r","testId":"a","outcome":"skip"}')).toThrow(
      'Line 1: "outcome" must be "pass" or "fail", got "skip"',
    );
  });
});

describe("serializeHistoryJsonl", () => {
  it("writes one record per line with a stable key order", () => {
    const records = [
      { outcome: "fail", testId: "b", runId: "r1" },
      { testId: "a", runId: "r2", outcome: "pass" },
    ] as TestHistoryRecord[];

    expect(serializeHistoryJsonl(records)).toBe(
      '{"runId":"r1","testId":"b","outcome":"fail"}\n' +
        '{"runId":"r2","testId":"a","outcome":"pass"}\n',
    );
  });

  it("serializes an empty history to an empty string", () => {
    expect(serializeHistoryJsonl([])).toBe("");
  });

  it("round-trips through parseHistoryJsonl", () => {
    const records = buildHistory("suite > test \"quoted\"", ["pass", "fail", "pass"]);
    expect(parseHistoryJsonl(serializeHistoryJsonl(records))).toEqual(records);
  });
});

describe("appendRun", () => {
  it("appends results sorted by testId regardless of reporter order", () => {
    const results: TestRunResult[] = [
      { testId: "c", outcome: "pass" },
      { testId: "a", outcome: "fail" },
      { testId: "b", outcome: "pass" },
    ];

    expect(appendRun([], "r1", results)).toEqual([
      { runId: "r1", testId: "a", outcome: "fail" },
      { runId: "r1", testId: "b", outcome: "pass" },
      { runId: "r1", testId: "c", outcome: "pass" },
    ]);
  });

  it("keeps only the most recent maxRuns distinct runs", () => {
    let history: TestHistoryRecord[] = [];
    for (let i = 1; i <= 4; i += 1) {
      history = appendRun(history, `r${i}`, [
        { testId: "a", outcome: "pass" },
        { testId: "b", outcome: i % 2 === 0 ? "fail" : "pass" },
      ], { maxRuns: 2 });
    }

    expect(history).toEqual([
      { runId: "r3", testId: "a", outcome: "pass" },
      { runId: "r3", testId: "b", outcome: "pass" },
      { runId: "r4", testId: "a", outcome: "pass" },
      { runId: "r4", testId: "b", outcome: "fail" },
    ]);
  });

  it("defaults to a window of DEFAULT_MAX_RUNS runs", () => {
    let history: TestHistoryRecord[] = [];
    for (let i = 1; i <= DEFAULT_MAX_RUNS + 5; i += 1) {
      history = appendRun(history, `r${i}`, [{ testId: "a", outcome: "pass" }]);
    }

    expect(history).toHaveLength(DEFAULT_MAX_RUNS);
    expect(history[0].runId).toBe("r6");
    expect(history[history.length - 1].runId).toBe(`r${DEFAULT_MAX_RUNS + 5}`);
  });

  it("leaves the history unchanged when a run has no results", () => {
    const history = appendRun(buildHistory("a", ["pass"]), "empty", []);
    expect(history).toEqual(buildHistory("a", ["pass"]));
  });

  it("does not mutate its inputs", () => {
    const history = buildHistory("a", ["pass", "fail"]);
    const results: TestRunResult[] = [
      { testId: "z", outcome: "pass" },
      { testId: "a", outcome: "fail" },
    ];
    const historySnapshot = structuredClone(history);
    const resultsSnapshot = structuredClone(results);

    appendRun(history, "run-3", results, { maxRuns: 1 });

    expect(history).toEqual(historySnapshot);
    expect(results).toEqual(resultsSnapshot);
  });

  it("rejects a run id that is already recorded", () => {
    const history = buildHistory("a", ["pass"]);
    expect(() => appendRun(history, "run-1", [{ testId: "a", outcome: "pass" }])).toThrow(
      'Run "run-1" is already recorded in the history',
    );
  });

  it("rejects duplicate and invalid results", () => {
    expect(() =>
      appendRun([], "r1", [
        { testId: "a", outcome: "pass" },
        { testId: "a", outcome: "fail" },
      ]),
    ).toThrow('Duplicate result for test "a" in run "r1"');
    expect(() =>
      appendRun([], "r1", [{ testId: "a", outcome: "skip" as TestOutcome }]),
    ).toThrow('Invalid outcome for test "a": expected "pass" or "fail", got "skip"');
    expect(() => appendRun([], "r1", [{ testId: "", outcome: "pass" }])).toThrow(
      "testId must be a non-empty string",
    );
    expect(() => appendRun([], "", [])).toThrow("runId must be a non-empty string");
  });

  it("rejects a non-positive or fractional maxRuns", () => {
    expect(() => appendRun([], "r1", [], { maxRuns: 0 })).toThrow(
      "maxRuns must be a positive integer, got 0",
    );
    expect(() => appendRun([], "r1", [], { maxRuns: 1.5 })).toThrow(
      "maxRuns must be a positive integer, got 1.5",
    );
  });
});

describe("classifyFailures", () => {
  it("treats a test with no history as a new regression", () => {
    expect(classifyFailures([], ["brand-new"])).toEqual([
      { testId: "brand-new", verdict: "new_regression", sampleSize: 0, failures: 0, failureRate: 0 },
    ]);
  });

  it("treats a historically stable test as a new regression", () => {
    const history = buildHistory("a", ["pass", "pass", "pass", "pass", "pass"]);
    expect(classifyFailures(history, ["a"])[0]).toEqual({
      testId: "a",
      verdict: "new_regression",
      sampleSize: 5,
      failures: 0,
      failureRate: 0,
    });
  });

  it("flags an intermittently failing test as a chronic flake", () => {
    const history = buildHistory("a", ["pass", "fail", "pass", "pass", "fail"]);
    expect(classifyFailures(history, ["a"])[0]).toEqual({
      testId: "a",
      verdict: "chronic_flake",
      sampleSize: 5,
      failures: 2,
      failureRate: 0.4,
    });
  });

  it("flags an always-failing test as a chronic failure", () => {
    const history = buildHistory("a", ["fail", "fail", "fail", "fail", "fail"]);
    expect(classifyFailures(history, ["a"])[0].verdict).toBe("chronic_failure");
  });

  it("requires minSamples historical runs before blaming history", () => {
    const history = buildHistory("a", ["fail", "pass", "fail", "pass"]);

    expect(classifyFailures(history, ["a"])[0].verdict).toBe("new_regression");
    expect(classifyFailures(history, ["a"], { minSamples: 4 })[0].verdict).toBe("chronic_flake");
  });

  it("applies the flake threshold inclusively", () => {
    const history = buildHistory("a", [
      "fail", "pass", "pass", "pass", "pass", "pass", "pass", "pass", "pass", "pass",
    ]);

    expect(classifyFailures(history, ["a"])[0].verdict).toBe("chronic_flake");
    expect(classifyFailures(history, ["a"], { flakeThreshold: 0.11 })[0].verdict).toBe(
      "new_regression",
    );
  });

  it("applies a configurable chronic failure threshold", () => {
    const history = buildHistory("a", ["fail", "fail", "fail", "fail", "pass"]);

    expect(classifyFailures(history, ["a"])[0].verdict).toBe("chronic_flake");
    expect(classifyFailures(history, ["a"], { failureThreshold: 0.8 })[0].verdict).toBe(
      "chronic_failure",
    );
  });

  it("never blames history when the test never failed, even with a zero threshold", () => {
    const history = buildHistory("a", ["pass", "pass", "pass", "pass", "pass"]);
    expect(classifyFailures(history, ["a"], { flakeThreshold: 0 })[0].verdict).toBe(
      "new_regression",
    );
  });

  it("distinguishes chronic flakes from new regressions in one report, sorted and deduplicated", () => {
    let history: TestHistoryRecord[] = [];
    for (let i = 1; i <= 6; i += 1) {
      history = appendRun(history, `r${i}`, [
        { testId: "stable", outcome: "pass" },
        { testId: "flaky", outcome: i % 3 === 0 ? "fail" : "pass" },
      ]);
    }

    const verdicts = classifyFailures(history, ["stable", "flaky", "unknown", "flaky"]).map(
      ({ testId, verdict }) => ({ testId, verdict }),
    );

    expect(verdicts).toEqual([
      { testId: "flaky", verdict: "chronic_flake" },
      { testId: "stable", verdict: "new_regression" },
      { testId: "unknown", verdict: "new_regression" },
    ]);
  });

  it("returns an empty list when nothing is failing", () => {
    expect(classifyFailures(buildHistory("a", ["fail"]), [])).toEqual([]);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const history = buildHistory("a", ["pass", "fail", "pass", "fail", "pass"]);
    const failing = ["b", "a"];
    const historySnapshot = structuredClone(history);

    const first = classifyFailures(history, failing);
    const second = classifyFailures(history, failing);

    expect(second).toEqual(first);
    expect(history).toEqual(historySnapshot);
    expect(failing).toEqual(["b", "a"]);
  });

  it("rejects invalid options", () => {
    expect(() => classifyFailures([], [], { minSamples: 0 })).toThrow(
      "minSamples must be a positive integer, got 0",
    );
    expect(() => classifyFailures([], [], { flakeThreshold: 1.5 })).toThrow(
      "flakeThreshold must be a number between 0 and 1, got 1.5",
    );
    expect(() => classifyFailures([], [], { failureThreshold: Number.NaN })).toThrow(
      "failureThreshold must be a number between 0 and 1, got NaN",
    );
    expect(() =>
      classifyFailures([], [], { flakeThreshold: 0.6, failureThreshold: 0.5 }),
    ).toThrow("flakeThreshold must not exceed failureThreshold");
  });
});
