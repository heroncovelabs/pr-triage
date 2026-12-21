import { describe, expect, it } from "vitest";
import { auditWorkflowTimeouts } from "../src/workflow_timeout_auditor.js";
import type { JobRuntimeSample, WorkflowJobConfig } from "../src/workflow_timeout_auditor.js";

function samples(jobId: string, durations: number[]): JobRuntimeSample[] {
  return durations.map((durationMinutes) => ({ jobId, durationMinutes }));
}

describe("auditWorkflowTimeouts", () => {
  it("accepts a job with a timeout within the ceiling", () => {
    const report = auditWorkflowTimeouts([{ id: "build", timeoutMinutes: 30 }]);

    expect(report.flaggedCount).toBe(0);
    expect(report.jobs).toEqual([
      {
        jobId: "build",
        configuredMinutes: 30,
        issues: [],
        sampleCount: 0,
        p95Minutes: null,
        recommendedMinutes: null,
      },
    ]);
  });

  it("flags missing timeouts whether undefined or null", () => {
    const report = auditWorkflowTimeouts([{ id: "a" }, { id: "b", timeoutMinutes: null }]);

    expect(report.flaggedCount).toBe(2);
    expect(report.jobs.map((job) => job.issues)).toEqual([["MISSING_TIMEOUT"], ["MISSING_TIMEOUT"]]);
    expect(report.jobs.map((job) => job.configuredMinutes)).toEqual([null, null]);
  });

  it("flags timeouts above 60 minutes but not exactly 60", () => {
    const report = auditWorkflowTimeouts([
      { id: "at-limit", timeoutMinutes: 60 },
      { id: "over-limit", timeoutMinutes: 61 },
      { id: "default-gha", timeoutMinutes: 360 },
    ]);

    expect(report.jobs.map((job) => [job.jobId, job.issues])).toEqual([
      ["at-limit", []],
      ["default-gha", ["EXCESSIVE_TIMEOUT"]],
      ["over-limit", ["EXCESSIVE_TIMEOUT"]],
    ]);
    expect(report.flaggedCount).toBe(2);
  });

  it("flags non-positive or non-finite timeouts as invalid", () => {
    const report = auditWorkflowTimeouts([
      { id: "zero", timeoutMinutes: 0 },
      { id: "negative", timeoutMinutes: -5 },
      { id: "nan", timeoutMinutes: Number.NaN },
      { id: "infinite", timeoutMinutes: Infinity },
    ]);

    expect(report.jobs.every((job) => job.issues[0] === "INVALID_TIMEOUT")).toBe(true);
    expect(report.flaggedCount).toBe(4);
  });

  it("recommends ceil(P95 * 1.5) from historical runtimes", () => {
    // 20 runs of 1..20 minutes: nearest-rank P95 is the 19th value.
    const durations = Array.from({ length: 20 }, (_, index) => index + 1);
    const report = auditWorkflowTimeouts(
      [{ id: "test", timeoutMinutes: 45 }],
      samples("test", durations),
    );

    expect(report.jobs[0]).toMatchObject({ sampleCount: 20, p95Minutes: 19, recommendedMinutes: 29 });
  });

  it("computes P95 independently of sample order", () => {
    const ordered = auditWorkflowTimeouts([{ id: "j" }], samples("j", [1, 2, 3, 4, 10]));
    const shuffled = auditWorkflowTimeouts([{ id: "j" }], samples("j", [10, 3, 1, 4, 2]));

    expect(shuffled).toEqual(ordered);
    expect(ordered.jobs[0].p95Minutes).toBe(10);
  });

  it("uses the single sample as P95", () => {
    const report = auditWorkflowTimeouts([{ id: "lint" }], samples("lint", [8]));

    expect(report.jobs[0]).toMatchObject({ p95Minutes: 8, recommendedMinutes: 12 });
  });

  it("clamps recommendations to the minimum and maximum caps", () => {
    const report = auditWorkflowTimeouts(
      [{ id: "fast" }, { id: "slow" }],
      [...samples("fast", [0.5, 1]), ...samples("slow", [50, 55])],
    );

    expect(report.jobs.map((job) => [job.jobId, job.recommendedMinutes])).toEqual([
      ["fast", 5],
      ["slow", 60],
    ]);
  });

  it("honours custom ceiling, floor and headroom options", () => {
    const report = auditWorkflowTimeouts(
      [{ id: "e2e", timeoutMinutes: 40 }, { id: "unit" }],
      [...samples("e2e", [20]), ...samples("unit", [1])],
      { maxTimeoutMinutes: 30, minTimeoutMinutes: 2, headroomFactor: 1.2 },
    );

    expect(report.jobs).toEqual([
      {
        jobId: "e2e",
        configuredMinutes: 40,
        issues: ["EXCESSIVE_TIMEOUT"],
        sampleCount: 1,
        p95Minutes: 20,
        recommendedMinutes: 24,
      },
      {
        jobId: "unit",
        configuredMinutes: null,
        issues: ["MISSING_TIMEOUT"],
        sampleCount: 1,
        p95Minutes: 1,
        recommendedMinutes: 2,
      },
    ]);
  });

  it("ignores history for jobs that are not audited", () => {
    const report = auditWorkflowTimeouts(
      [{ id: "build", timeoutMinutes: 20 }],
      [...samples("build", [10]), ...samples("removed-job", [999])],
    );

    expect(report.jobs).toHaveLength(1);
    expect(report.jobs[0].recommendedMinutes).toBe(15);
  });

  it("sorts jobs by id regardless of input order", () => {
    const jobs: WorkflowJobConfig[] = [{ id: "zeta" }, { id: "alpha" }, { id: "Mid" }];
    const report = auditWorkflowTimeouts(jobs);

    expect(report.jobs.map((job) => job.jobId)).toEqual(["Mid", "alpha", "zeta"]);
  });

  it("returns an empty report for no jobs", () => {
    expect(auditWorkflowTimeouts([])).toEqual({ jobs: [], flaggedCount: 0 });
  });

  it("does not mutate its inputs", () => {
    const jobs: WorkflowJobConfig[] = [{ id: "b" }, { id: "a", timeoutMinutes: 90 }];
    const history = samples("a", [9, 3, 6]);
    const jobsCopy = structuredClone(jobs);
    const historyCopy = structuredClone(history);

    auditWorkflowTimeouts(jobs, history);

    expect(jobs).toEqual(jobsCopy);
    expect(history).toEqual(historyCopy);
  });

  it("rejects duplicate job ids", () => {
    expect(() => auditWorkflowTimeouts([{ id: "build" }, { id: "build" }])).toThrow(
      'duplicate job id "build"',
    );
  });

  it("rejects invalid runtime samples", () => {
    expect(() => auditWorkflowTimeouts([{ id: "j" }], samples("j", [-1]))).toThrow(RangeError);
    expect(() => auditWorkflowTimeouts([{ id: "j" }], samples("j", [Number.NaN]))).toThrow(RangeError);
  });

  it("rejects invalid options", () => {
    const jobs = [{ id: "j" }];
    expect(() => auditWorkflowTimeouts(jobs, [], { maxTimeoutMinutes: 0 })).toThrow(RangeError);
    expect(() => auditWorkflowTimeouts(jobs, [], { minTimeoutMinutes: -1 })).toThrow(RangeError);
    expect(() => auditWorkflowTimeouts(jobs, [], { headroomFactor: Infinity })).toThrow(RangeError);
    expect(() =>
      auditWorkflowTimeouts(jobs, [], { minTimeoutMinutes: 30, maxTimeoutMinutes: 20 }),
    ).toThrow("must not exceed");
  });
});
