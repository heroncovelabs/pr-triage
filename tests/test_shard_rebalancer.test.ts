import { describe, expect, it } from "vitest";
import { rebalanceTestShards } from "../src/test_shard_rebalancer.js";
import type { TestFileDuration } from "../src/test_shard_rebalancer.js";

const files = (durations: Record<string, number>): TestFileDuration[] =>
  Object.entries(durations).map(([file, durationMs]) => ({ file, durationMs }));

describe("rebalanceTestShards", () => {
  it("assigns longest files first to the lightest shard", () => {
    const plan = rebalanceTestShards(files({ a: 7, b: 6, c: 5, d: 4, e: 3 }), 2);
    expect(plan.shards).toEqual([
      { index: 0, files: ["a", "d", "e"], totalDurationMs: 14 },
      { index: 1, files: ["b", "c"], totalDurationMs: 11 },
    ]);
    expect(plan.totalDurationMs).toBe(25);
    expect(plan.makespanMs).toBe(14);
    expect(plan.idealShardDurationMs).toBe(12.5);
    expect(plan.imbalanceRatio).toBeCloseTo(1.12, 10);
  });

  it("reaches a perfect split when one exists for LPT", () => {
    const plan = rebalanceTestShards(files({ w: 30, x: 20, y: 10, z: 20, v: 10 }), 3);
    expect(plan.shards.map((shard) => shard.totalDurationMs)).toEqual([30, 30, 30]);
    expect(plan.makespanMs).toBe(30);
    expect(plan.imbalanceRatio).toBe(1);
  });

  it("is independent of input order", () => {
    const input = files({ "tests/a.test.ts": 4, "tests/b.test.ts": 9, "tests/c.test.ts": 2, "tests/d.test.ts": 9 });
    const reversed = [...input].reverse();
    expect(rebalanceTestShards(reversed, 2)).toEqual(rebalanceTestShards(input, 2));
  });

  it("breaks duration ties by file path and shard ties by lowest index", () => {
    const plan = rebalanceTestShards(files({ c: 5, a: 5, b: 5 }), 2);
    expect(plan.shards.map((shard) => shard.files)).toEqual([["a", "c"], ["b"]]);
  });

  it("does not mutate the input", () => {
    const input = files({ b: 1, a: 2 });
    const snapshot = structuredClone(input);
    rebalanceTestShards(input, 2);
    expect(input).toEqual(snapshot);
  });

  it("puts everything on one shard when shardCount is 1", () => {
    const plan = rebalanceTestShards(files({ a: 3, b: 1, c: 2 }), 1);
    expect(plan.shards).toEqual([{ index: 0, files: ["a", "c", "b"], totalDurationMs: 6 }]);
    expect(plan.imbalanceRatio).toBe(1);
  });

  it("leaves extra shards empty when there are more shards than files", () => {
    const plan = rebalanceTestShards(files({ a: 8, b: 2 }), 4);
    expect(plan.shards.map((shard) => shard.files)).toEqual([["a"], ["b"], [], []]);
    expect(plan.makespanMs).toBe(8);
    expect(plan.idealShardDurationMs).toBe(2.5);
    expect(plan.imbalanceRatio).toBe(3.2);
  });

  it("reports a single dominant file as the makespan", () => {
    const plan = rebalanceTestShards(files({ huge: 100, a: 1, b: 1, c: 1 }), 2);
    expect(plan.shards[0]).toEqual({ index: 0, files: ["huge"], totalDurationMs: 100 });
    expect(plan.shards[1].files).toEqual(["a", "b", "c"]);
    expect(plan.makespanMs).toBe(100);
  });

  it("handles an empty file list", () => {
    const plan = rebalanceTestShards([], 3);
    expect(plan.shards).toHaveLength(3);
    expect(plan.shards.every((shard) => shard.files.length === 0)).toBe(true);
    expect(plan.totalDurationMs).toBe(0);
    expect(plan.makespanMs).toBe(0);
    expect(plan.imbalanceRatio).toBe(1);
  });

  it("handles zero-duration files", () => {
    const plan = rebalanceTestShards(files({ a: 0, b: 0, c: 0 }), 2);
    expect(plan.shards.map((shard) => shard.files)).toEqual([["a", "c"], ["b"]]);
    expect(plan.imbalanceRatio).toBe(1);
  });

  it("supports fractional durations", () => {
    const plan = rebalanceTestShards(files({ a: 1.5, b: 0.5, c: 1 }), 2);
    expect(plan.shards.map((shard) => shard.totalDurationMs)).toEqual([1.5, 1.5]);
    expect(plan.imbalanceRatio).toBe(1);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid shardCount %s",
    (shardCount) => {
      expect(() => rebalanceTestShards(files({ a: 1 }), shardCount)).toThrow(RangeError);
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("rejects invalid duration %s", (durationMs) => {
    expect(() => rebalanceTestShards([{ file: "a", durationMs }], 2)).toThrow(/invalid duration for a/);
  });

  it("rejects duplicate files", () => {
    const input = [
      { file: "a", durationMs: 1 },
      { file: "a", durationMs: 2 },
    ];
    expect(() => rebalanceTestShards(input, 2)).toThrow("duplicate test file: a");
  });

  it("rejects empty file paths", () => {
    expect(() => rebalanceTestShards([{ file: "", durationMs: 1 }], 2)).toThrow(/must not be empty/);
  });
});
