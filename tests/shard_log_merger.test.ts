import { describe, expect, it } from "vitest";
import { mergeShardLogs, type ShardLog } from "../src/shard_log_merger.js";

const vitestFail = (file: string, test: string, message: string): string =>
  ` FAIL  ${file} > ${test}\n${message}\n`;

const shard1: ShardLog = {
  shard: "1/3",
  log: vitestFail("tests/a.test.ts", "adds", "AssertionError: expected 1 to be 2") +
    vitestFail("tests/b.test.ts", "b works", "Error: boom"),
  startedAtMs: 1_000,
  durationMs: 5_000,
};
const shard2: ShardLog = {
  shard: "2/3",
  log: vitestFail("tests/a.test.ts", "adds", "AssertionError: expected 1 to be 3"),
  startedAtMs: 500,
  durationMs: 7_000,
};
const shard3: ShardLog = {
  shard: "3/3",
  log: "all tests passed\n",
  startedAtMs: 2_000,
  durationMs: 1_000,
};

describe("mergeShardLogs", () => {
  it("deduplicates failures across shards while preserving provenance", () => {
    const report = mergeShardLogs([shard1, shard2, shard3]);

    expect(report.totalShards).toBe(3);
    expect(report.failedShards).toBe(2);
    expect(report.failures.map((f) => [f.filePath, f.testName, f.shards])).toEqual([
      ["tests/a.test.ts", "adds", ["1/3", "2/3"]],
      ["tests/b.test.ts", "b works", ["1/3"]],
    ]);

    const [adds] = report.failures;
    expect(adds.runner).toBe("vitest");
    expect(adds.message).toBe("AssertionError: expected 1 to be 2");
    expect(adds.occurrences).toEqual([
      { shard: "1/3", startedAtMs: 1_000, durationMs: 5_000, finishedAtMs: 6_000, message: "AssertionError: expected 1 to be 2" },
      { shard: "2/3", startedAtMs: 500, durationMs: 7_000, finishedAtMs: 7_500, message: "AssertionError: expected 1 to be 3" },
    ]);
    expect(adds.firstSeenAtMs).toBe(500);
  });

  it("summarizes per-shard timing and overall wall clock", () => {
    const report = mergeShardLogs([shard1, shard2, shard3]);

    expect(report.shards).toEqual([
      { shard: "1/3", startedAtMs: 1_000, durationMs: 5_000, finishedAtMs: 6_000, failureCount: 2 },
      { shard: "2/3", startedAtMs: 500, durationMs: 7_000, finishedAtMs: 7_500, failureCount: 1 },
      { shard: "3/3", startedAtMs: 2_000, durationMs: 1_000, finishedAtMs: 3_000, failureCount: 0 },
    ]);
    expect(report.startedAtMs).toBe(500);
    expect(report.finishedAtMs).toBe(7_500);
    expect(report.wallClockMs).toBe(7_000);
    expect(report.totalShardDurationMs).toBe(13_000);
  });

  it("produces identical output regardless of input order", () => {
    const forward = mergeShardLogs([shard1, shard2, shard3]);
    const reversed = mergeShardLogs([shard3, shard2, shard1]);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("does not mutate its input", () => {
    const input = [shard2, shard1];
    const snapshot = JSON.parse(JSON.stringify(input));
    mergeShardLogs(input);
    expect(input).toEqual(snapshot);
    expect(input.map((s) => s.shard)).toEqual(["2/3", "1/3"]);
  });

  it("keeps failures from different runners or files distinct", () => {
    const report = mergeShardLogs([
      { shard: "a", log: "FAILED tests/test_x.py::test_one - AssertionError: nope\n" },
      { shard: "b", log: vitestFail("tests/x.test.ts", "test_one", "Error: nope") },
    ]);
    expect(report.failures.map((f) => [f.runner, f.filePath, f.testName, f.shards])).toEqual([
      ["pytest", "tests/test_x.py", "test_one", ["a"]],
      ["vitest", "tests/x.test.ts", "test_one", ["b"]],
    ]);
  });

  it("counts a failure reported twice within one shard once", () => {
    const log = vitestFail("tests/a.test.ts", "adds", "Error: first") + vitestFail("tests/a.test.ts", "adds", "Error: retry");
    const report = mergeShardLogs([{ shard: "1", log }]);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].occurrences).toHaveLength(1);
    expect(report.shards[0].failureCount).toBe(1);
  });

  it("returns an empty report for no shards", () => {
    expect(mergeShardLogs([])).toEqual({
      totalShards: 0,
      failedShards: 0,
      shards: [],
      failures: [],
      startedAtMs: null,
      finishedAtMs: null,
      wallClockMs: null,
      totalShardDurationMs: 0,
    });
  });

  it("handles empty logs and unknown timing", () => {
    const report = mergeShardLogs([
      { shard: "1", log: "" },
      { shard: "2", log: vitestFail("tests/a.test.ts", "adds", "Error: x"), durationMs: 300 },
    ]);
    expect(report.failedShards).toBe(1);
    expect(report.shards).toEqual([
      { shard: "1", startedAtMs: null, durationMs: null, finishedAtMs: null, failureCount: 0 },
      { shard: "2", startedAtMs: null, durationMs: 300, finishedAtMs: null, failureCount: 1 },
    ]);
    expect(report.failures[0].firstSeenAtMs).toBeNull();
    expect(report.startedAtMs).toBeNull();
    expect(report.finishedAtMs).toBeNull();
    expect(report.wallClockMs).toBeNull();
    expect(report.totalShardDurationMs).toBe(300);
  });

  it("ignores unknown start times when computing first sighting", () => {
    const failing = vitestFail("tests/a.test.ts", "adds", "Error: x");
    const report = mergeShardLogs([
      { shard: "1", log: failing },
      { shard: "2", log: failing, startedAtMs: 42 },
    ]);
    expect(report.failures[0].firstSeenAtMs).toBe(42);
    expect(report.startedAtMs).toBe(42);
  });

  it("strips ANSI codes and CRLF line endings from shard logs", () => {
    const log = "\u001b[31m FAIL \u001b[0m tests/a.test.ts > adds\r\nError: x\r\n";
    const report = mergeShardLogs([{ shard: "1", log }]);
    expect(report.failures.map((f) => [f.filePath, f.testName, f.message])).toEqual([
      ["tests/a.test.ts", "adds", "Error: x"],
    ]);
  });

  it("rejects duplicate or empty shard identifiers", () => {
    expect(() => mergeShardLogs([{ shard: "1", log: "" }, { shard: "1", log: "" }])).toThrow(/duplicate shard/);
    expect(() => mergeShardLogs([{ shard: "  ", log: "" }])).toThrow(/non-empty/);
  });

  it("rejects negative or non-finite timing", () => {
    expect(() => mergeShardLogs([{ shard: "1", log: "", startedAtMs: -1 }])).toThrow(RangeError);
    expect(() => mergeShardLogs([{ shard: "1", log: "", durationMs: Number.NaN }])).toThrow(/durationMs/);
    expect(() => mergeShardLogs([{ shard: "1", log: "", durationMs: Infinity }])).toThrow(RangeError);
  });
});
