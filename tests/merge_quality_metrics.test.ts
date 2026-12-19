import { describe, expect, it } from "vitest";
import {
  computeMergeQualityMetrics,
  summarizePrHistory,
  summarizeTimeToMerge,
} from "../src/merge_quality_metrics.js";
import type { PrTriageHistory, TriageEventKind } from "../src/merge_quality_metrics.js";

const HOUR = 3_600_000;

function pr(prId: string, events: ReadonlyArray<[TriageEventKind, number]>): PrTriageHistory {
  return { prId, events: events.map(([kind, hours]) => ({ kind, at: hours * HOUR })) };
}

describe("summarizePrHistory", () => {
  it("reports a clean accepted merge", () => {
    const history = pr("1", [["opened", 0], ["accepted", 1], ["merged", 3]]);
    expect(summarizePrHistory(history)).toEqual({
      prId: "1",
      accepted: true,
      merged: true,
      repairRounds: 0,
      timeToMergeMs: 3 * HOUR,
    });
  });

  it("counts repair rounds before the merge only", () => {
    const history = pr("2", [
      ["opened", 0],
      ["accepted", 1],
      ["repair", 2],
      ["repair", 4],
      ["merged", 5],
      ["repair", 6],
    ]);
    expect(summarizePrHistory(history)).toMatchObject({ repairRounds: 2, timeToMergeMs: 5 * HOUR });
  });

  it("orders events by time regardless of input order", () => {
    const history = pr("3", [["merged", 10], ["accepted", 4], ["opened", 2]]);
    expect(summarizePrHistory(history)).toMatchObject({
      accepted: true,
      merged: true,
      timeToMergeMs: 8 * HOUR,
    });
  });

  it("ignores acceptance that happens after the merge", () => {
    const history = pr("4", [["opened", 0], ["merged", 1], ["accepted", 2]]);
    expect(summarizePrHistory(history)).toMatchObject({ accepted: false, merged: true });
  });

  it("handles unmerged and empty histories", () => {
    expect(summarizePrHistory(pr("5", [["opened", 0], ["repair", 1], ["closed", 2]]))).toEqual({
      prId: "5",
      accepted: false,
      merged: false,
      repairRounds: 1,
      timeToMergeMs: null,
    });
    expect(summarizePrHistory(pr("6", []))).toEqual({
      prId: "6",
      accepted: false,
      merged: false,
      repairRounds: 0,
      timeToMergeMs: null,
    });
  });

  it("uses the first merge event when several are recorded", () => {
    const history = pr("7", [["opened", 0], ["merged", 2], ["merged", 5]]);
    expect(summarizePrHistory(history).timeToMergeMs).toBe(2 * HOUR);
  });

  it("does not mutate its input", () => {
    const history = pr("8", [["merged", 3], ["opened", 0]]);
    const snapshot = JSON.parse(JSON.stringify(history));
    summarizePrHistory(history);
    expect(history).toEqual(snapshot);
  });

  it("rejects invalid input", () => {
    expect(() => summarizePrHistory(pr("", []))).toThrow("prId must be a non-empty string");
    expect(() =>
      summarizePrHistory({ prId: "x", events: [{ kind: "approved" as TriageEventKind, at: 0 }] }),
    ).toThrow('Invalid event kind for PR "x": "approved"');
    expect(() => summarizePrHistory({ prId: "x", events: [{ kind: "opened", at: Number.NaN }] })).toThrow(
      'Invalid event time for PR "x": NaN',
    );
  });
});

describe("summarizeTimeToMerge", () => {
  it("returns null for no durations", () => {
    expect(summarizeTimeToMerge([])).toBeNull();
  });

  it("summarizes a single duration", () => {
    expect(summarizeTimeToMerge([5])).toEqual({
      count: 1,
      minMs: 5,
      maxMs: 5,
      meanMs: 5,
      medianMs: 5,
      p90Ms: 5,
    });
  });

  it("computes min, max, mean, median and nearest-rank p90", () => {
    const durations = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
    expect(summarizeTimeToMerge(durations)).toEqual({
      count: 10,
      minMs: 1,
      maxMs: 10,
      meanMs: 5.5,
      medianMs: 5.5,
      p90Ms: 9,
    });
    expect(summarizeTimeToMerge([3, 1, 2])?.medianMs).toBe(2);
  });
});

describe("computeMergeQualityMetrics", () => {
  const histories: PrTriageHistory[] = [
    pr("pr-c", [["opened", 0], ["accepted", 1], ["repair", 2], ["merged", 6]]),
    pr("pr-a", [["opened", 0], ["accepted", 1], ["merged", 2]]),
    pr("pr-d", [["opened", 0], ["accepted", 1], ["repair", 2], ["repair", 3], ["closed", 4]]),
    pr("pr-b", [["opened", 0], ["accepted", 1], ["merged", 4]]),
    pr("pr-e", [["opened", 0], ["closed", 1]]),
  ];

  it("computes rates, repair frequency and time-to-merge across histories", () => {
    const metrics = computeMergeQualityMetrics(histories);
    expect(metrics.totalPrs).toBe(5);
    expect(metrics.acceptedPrs).toBe(4);
    expect(metrics.mergedPrs).toBe(3);
    expect(metrics.mergedWithoutRepairPrs).toBe(2);
    expect(metrics.acceptedToMergedWithoutRepairRate).toBe(0.5);
    expect(metrics.repairRate).toBe(0.4);
    expect(metrics.meanRepairRounds).toBe(0.6);
    expect(metrics.repairRoundFrequency).toEqual([
      { repairRounds: 0, prCount: 3 },
      { repairRounds: 1, prCount: 1 },
      { repairRounds: 2, prCount: 1 },
    ]);
    expect(metrics.timeToMerge).toEqual({
      count: 3,
      minMs: 2 * HOUR,
      maxMs: 6 * HOUR,
      meanMs: 4 * HOUR,
      medianMs: 4 * HOUR,
      p90Ms: 6 * HOUR,
    });
    expect(metrics.outcomes.map((o) => o.prId)).toEqual(["pr-a", "pr-b", "pr-c", "pr-d", "pr-e"]);
  });

  it("is independent of input order", () => {
    const reversed = [...histories].reverse();
    expect(computeMergeQualityMetrics(reversed)).toEqual(computeMergeQualityMetrics(histories));
  });

  it("does not count unaccepted merges as merged without repair", () => {
    const metrics = computeMergeQualityMetrics([pr("x", [["opened", 0], ["merged", 1]])]);
    expect(metrics.mergedPrs).toBe(1);
    expect(metrics.acceptedPrs).toBe(0);
    expect(metrics.mergedWithoutRepairPrs).toBe(0);
    expect(metrics.acceptedToMergedWithoutRepairRate).toBe(0);
  });

  it("returns zeroed metrics for no histories", () => {
    expect(computeMergeQualityMetrics([])).toEqual({
      totalPrs: 0,
      acceptedPrs: 0,
      mergedPrs: 0,
      mergedWithoutRepairPrs: 0,
      acceptedToMergedWithoutRepairRate: 0,
      repairRate: 0,
      meanRepairRounds: 0,
      repairRoundFrequency: [],
      timeToMerge: null,
      outcomes: [],
    });
  });

  it("reports a null time-to-merge when nothing merged", () => {
    const metrics = computeMergeQualityMetrics([pr("x", [["opened", 0], ["accepted", 1]])]);
    expect(metrics.timeToMerge).toBeNull();
    expect(metrics.acceptedToMergedWithoutRepairRate).toBe(0);
  });

  it("rejects duplicate PR ids", () => {
    expect(() => computeMergeQualityMetrics([pr("x", []), pr("x", [])])).toThrow(
      'Duplicate history for PR "x"',
    );
  });
});
