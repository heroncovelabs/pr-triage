import { describe, expect, it } from "vitest";
import {
  buildPrTestFlakeQuarantineTrackerTool,
  trackPrTestFlakeQuarantine,
  type PrFlakeReport,
} from "../src/pr_test_flake_quarantine_tracker.js";

const report = (prNumber: number, testId: string, reportedAt: number): PrFlakeReport => ({
  prNumber,
  testId,
  reportedAt,
});

describe("trackPrTestFlakeQuarantine", () => {
  it("quarantines a test once its report count reaches the threshold", () => {
    const result = trackPrTestFlakeQuarantine(
      [report(7, "a", 300), report(7, "a", 100), report(7, "a", 200), report(7, "b", 50)],
      2,
    );
    expect(result).toEqual({
      threshold: 2,
      quarantinedCount: 1,
      decisions: [
        {
          prNumber: 7,
          testId: "a",
          reportCount: 3,
          firstReportedAt: 100,
          lastReportedAt: 300,
          quarantined: true,
          quarantinedAt: 200,
        },
        {
          prNumber: 7,
          testId: "b",
          reportCount: 1,
          firstReportedAt: 50,
          lastReportedAt: 50,
          quarantined: false,
          quarantinedAt: null,
        },
      ],
    });
  });

  it("counts reports independently per pull request", () => {
    const result = trackPrTestFlakeQuarantine([report(1, "a", 1), report(2, "a", 2), report(1, "a", 3)], 2);
    expect(result.decisions.map((d) => [d.prNumber, d.reportCount, d.quarantined])).toEqual([
      [1, 2, true],
      [2, 1, false],
    ]);
    expect(result.quarantinedCount).toBe(1);
  });

  it("quarantines on exactly the threshold and with a threshold of one", () => {
    expect(trackPrTestFlakeQuarantine([report(3, "x", 10)], 1).decisions[0]).toMatchObject({
      quarantined: true,
      quarantinedAt: 10,
    });
    const atThreshold = trackPrTestFlakeQuarantine([report(3, "x", 10), report(3, "x", 20)], 2);
    expect(atThreshold.decisions[0]).toMatchObject({ quarantined: true, quarantinedAt: 20 });
    const below = trackPrTestFlakeQuarantine([report(3, "x", 10), report(3, "x", 20)], 3);
    expect(below.decisions[0]).toMatchObject({ quarantined: false, quarantinedAt: null });
  });

  it("sorts decisions by PR number numerically then test id", () => {
    const result = trackPrTestFlakeQuarantine(
      [report(10, "b", 1), report(2, "z", 1), report(10, "a", 1), report(2, "m", 1)],
      5,
    );
    expect(result.decisions.map((d) => `${d.prNumber}:${d.testId}`)).toEqual(["2:m", "2:z", "10:a", "10:b"]);
  });

  it("is independent of input order and does not mutate input", () => {
    const records = [report(4, "b", 30), report(4, "a", 20), report(4, "b", 10), report(5, "a", 5)];
    const snapshot = structuredClone(records);
    const forward = trackPrTestFlakeQuarantine(records, 2);
    const reversed = trackPrTestFlakeQuarantine([...records].reverse(), 2);
    expect(reversed).toEqual(forward);
    expect(records).toEqual(snapshot);
  });

  it("returns an empty result for no records", () => {
    expect(trackPrTestFlakeQuarantine([], 3)).toEqual({ threshold: 3, decisions: [], quarantinedCount: 0 });
  });

  it("rejects invalid thresholds", () => {
    for (const threshold of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => trackPrTestFlakeQuarantine([], threshold)).toThrow(RangeError);
    }
  });

  it("rejects invalid records with their index", () => {
    expect(() => trackPrTestFlakeQuarantine([report(1, "a", 1), report(0, "a", 1)], 1)).toThrow(
      /records\[1\]\.prNumber/,
    );
    expect(() => trackPrTestFlakeQuarantine([report(1.5, "a", 1)], 1)).toThrow(RangeError);
    expect(() => trackPrTestFlakeQuarantine([report(1, "", 1)], 1)).toThrow(TypeError);
    expect(() => trackPrTestFlakeQuarantine([report(1, "a", Number.NaN)], 1)).toThrow(
      /records\[0\]\.reportedAt/,
    );
  });
});

describe("buildPrTestFlakeQuarantineTrackerTool", () => {
  it("describes the tool and its input schema", () => {
    const tool = buildPrTestFlakeQuarantineTrackerTool();
    expect(tool.name).toBe("pr_test_flake_quarantine_tracker");
    expect(tool.description).toMatch(/flake/);
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["records", "threshold"] });
  });

  it("runs the tracker with the given input", () => {
    const tool = buildPrTestFlakeQuarantineTrackerTool();
    const records = [report(9, "t", 1), report(9, "t", 2)];
    expect(tool.run({ records, threshold: 2 })).toEqual(trackPrTestFlakeQuarantine(records, 2));
  });

  it("builds equal tools on each call", () => {
    const first = buildPrTestFlakeQuarantineTrackerTool();
    const second = buildPrTestFlakeQuarantineTrackerTool();
    expect(second.inputSchema).toEqual(first.inputSchema);
    expect(second.name).toBe(first.name);
  });
});
