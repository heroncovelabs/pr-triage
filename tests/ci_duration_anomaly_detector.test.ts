import { describe, expect, it } from "vitest";
import { detectCiDurationAnomalies } from "../src/ci_duration_anomaly_detector.js";

// median 100, MAD 1.5 -> scale max(2.2239, 5, 1) = 5
const STABLE = [100, 102, 98, 101, 99, 100, 103, 97];

describe("detectCiDurationAnomalies", () => {
  it("flags a significant, material slowdown as a regression", () => {
    const report = detectCiDurationAnomalies([{ job: "build", history: STABLE, current: 160 }]);
    expect(report.jobs).toEqual([
      {
        job: "build",
        status: "regression",
        current: 160,
        sampleCount: 8,
        median: 100,
        mad: 1.5,
        zScore: 12,
        increase: 60,
        relativeIncrease: 0.6,
      },
    ]);
    expect(report.anomalies.map((a) => a.job)).toEqual(["build"]);
  });

  it("treats normal jitter as ok", () => {
    const [result] = detectCiDurationAnomalies([{ job: "build", history: STABLE, current: 110 }]).jobs;
    expect(result.status).toBe("ok");
    expect(result.zScore).toBe(2);
  });

  it("never flags speedups", () => {
    const report = detectCiDurationAnomalies([{ job: "build", history: STABLE, current: 10 }]);
    expect(report.jobs[0].status).toBe("ok");
    expect(report.jobs[0].zScore).toBeLessThan(0);
    expect(report.anomalies).toEqual([]);
  });

  it("does not flag tiny fast jobs whose absolute slowdown is below the noise floor", () => {
    const [result] = detectCiDurationAnomalies([
      { job: "lint", history: [2, 2, 3, 2, 2, 3, 2], current: 10 },
    ]).jobs;
    expect(result.mad).toBe(0);
    expect(result.zScore).toBe(8);
    expect(result.status).toBe("below_noise_floor");
  });

  it("requires a minimum relative slowdown on long jobs", () => {
    const history = [1000, 1010, 990, 1005, 995];
    const minor = detectCiDurationAnomalies([{ job: "e2e", history, current: 1190 }]).jobs[0];
    expect(minor.zScore).toBeCloseTo(3.8, 10);
    expect(minor.relativeIncrease).toBeCloseTo(0.19, 10);
    expect(minor.status).toBe("below_noise_floor");

    const major = detectCiDurationAnomalies([{ job: "e2e", history, current: 1250 }]).jobs[0];
    expect(major.zScore).toBe(5);
    expect(major.status).toBe("regression");
  });

  it("is robust to outliers in history", () => {
    const [result] = detectCiDurationAnomalies([
      { job: "test", history: [100, 100, 100, 100, 100, 600], current: 160 },
    ]).jobs;
    expect(result.median).toBe(100);
    expect(result.mad).toBe(0);
    expect(result.zScore).toBe(12);
    expect(result.status).toBe("regression");
  });

  it("reports insufficient history without statistics", () => {
    const [result] = detectCiDurationAnomalies([{ job: "new", history: [100, 100], current: 900 }]).jobs;
    expect(result).toEqual({
      job: "new",
      status: "insufficient_history",
      current: 900,
      sampleCount: 2,
      median: null,
      mad: null,
      zScore: null,
      increase: null,
      relativeIncrease: null,
    });
  });

  it("handles an all-zero baseline using the absolute scale floor", () => {
    const [result] = detectCiDurationAnomalies([{ job: "noop", history: [0, 0, 0, 0, 0], current: 40 }]).jobs;
    expect(result.zScore).toBe(40);
    expect(result.relativeIncrease).toBeNull();
    expect(result.status).toBe("regression");
  });

  it("honours custom options", () => {
    const jobs = [{ job: "lint", history: [2, 2, 3, 2, 2], current: 10 }];
    const report = detectCiDurationAnomalies(jobs, { minAbsoluteIncrease: 5, minHistory: 3 });
    expect(report.jobs[0].status).toBe("regression");
    const strict = detectCiDurationAnomalies(jobs, { minAbsoluteIncrease: 5, zThreshold: 9 });
    expect(strict.jobs[0].status).toBe("ok");
    expect(detectCiDurationAnomalies(jobs, { minHistory: 6 }).jobs[0].status).toBe("insufficient_history");
  });

  it("sorts jobs by name and anomalies by z-score then name", () => {
    const report = detectCiDurationAnomalies([
      { job: "c", history: STABLE, current: 150 },
      { job: "a", history: STABLE, current: 100 },
      { job: "d", history: STABLE, current: 200 },
      { job: "b", history: STABLE, current: 150 },
    ]);
    expect(report.jobs.map((j) => j.job)).toEqual(["a", "b", "c", "d"]);
    expect(report.anomalies.map((j) => j.job)).toEqual(["d", "b", "c"]);
  });

  it("is deterministic and does not mutate inputs", () => {
    const history = [103, 97, 100, 101, 99];
    const jobs = [{ job: "build", history, current: 140 }];
    const first = detectCiDurationAnomalies(jobs);
    expect(detectCiDurationAnomalies(jobs)).toEqual(first);
    expect(history).toEqual([103, 97, 100, 101, 99]);
  });

  it("returns an empty report for no jobs", () => {
    expect(detectCiDurationAnomalies([])).toEqual({ jobs: [], anomalies: [] });
  });

  it("rejects invalid durations, duplicate jobs, and invalid options", () => {
    expect(() => detectCiDurationAnomalies([{ job: "x", history: STABLE, current: -1 }])).toThrow(RangeError);
    expect(() => detectCiDurationAnomalies([{ job: "x", history: [1, NaN], current: 1 }])).toThrow(
      /history\[1\]/,
    );
    expect(() =>
      detectCiDurationAnomalies([
        { job: "x", history: STABLE, current: 1 },
        { job: "x", history: STABLE, current: 2 },
      ]),
    ).toThrow(/duplicate job: x/);
    expect(() => detectCiDurationAnomalies([], { zThreshold: 0 })).toThrow(RangeError);
    expect(() => detectCiDurationAnomalies([], { minHistory: 1.5 })).toThrow(RangeError);
    expect(() => detectCiDurationAnomalies([], { minAbsoluteIncrease: -1 })).toThrow(RangeError);
    expect(() => detectCiDurationAnomalies([], { minScale: 0 })).toThrow(RangeError);
  });
});
