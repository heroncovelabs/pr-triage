import { describe, expect, it } from "vitest";
import { attributeCiCost, formatCiCostTable } from "../src/ci_cost_attribution.js";
import type { CiJobRun } from "../src/ci_cost_attribution.js";

const RUNS: CiJobRun[] = [
  { workflow: "ci", job: "test", durationSeconds: 600, outcome: "failure", failureClass: "infra", attempt: 1 },
  { workflow: "ci", job: "test", durationSeconds: 590, outcome: "failure", failureClass: "infra", attempt: 2 },
  { workflow: "ci", job: "test", durationSeconds: 610, outcome: "success", attempt: 3 },
  { workflow: "ci", job: "lint", durationSeconds: 61, outcome: "success" },
  { workflow: "release", job: "build", durationSeconds: 1200, outcome: "failure", failureClass: "test", runner: "macos" },
  { workflow: "release", job: "build", durationSeconds: 30, outcome: "cancelled", attempt: 2, runner: "macos" },
];

const OPTIONS = { defaultRatePerMinute: 0.01, ratesPerMinute: { macos: 0.1 } };

describe("attributeCiCost", () => {
  it("bills whole minutes per run and computes totals and waste", () => {
    const report = attributeCiCost(RUNS, OPTIONS);

    // 10 + 10 + 11 + 2 = 33 linux minutes, 20 + 1 = 21 macos minutes.
    expect(report.totals).toEqual({
      runs: 6,
      wastedRuns: 4,
      minutes: 54,
      cost: 2.43,
      wastedMinutes: 41,
      wastedCost: 2.3,
    });
  });

  it("attributes cost by workflow, most expensive first", () => {
    const report = attributeCiCost(RUNS, OPTIONS);

    expect(report.byWorkflow).toEqual([
      { key: "release", runs: 2, wastedRuns: 2, minutes: 21, cost: 2.1, wastedMinutes: 21, wastedCost: 2.1 },
      { key: "ci", runs: 4, wastedRuns: 2, minutes: 33, cost: 0.33, wastedMinutes: 20, wastedCost: 0.2 },
    ]);
  });

  it("attributes cost by workflow and job", () => {
    const report = attributeCiCost(RUNS, OPTIONS);

    expect(report.byJob.map((b) => [b.workflow, b.job, b.minutes, b.cost])).toEqual([
      ["release", "build", 21, 2.1],
      ["ci", "test", 31, 0.31],
      ["ci", "lint", 2, 0.02],
    ]);
  });

  it("attributes waste by failure class, defaulting cancelled and unclassified runs", () => {
    const report = attributeCiCost(
      [...RUNS, { workflow: "ci", job: "e2e", durationSeconds: 120, outcome: "failure" }],
      OPTIONS,
    );

    expect(report.byFailureClass.map((b) => [b.key, b.wastedRuns, b.wastedMinutes, b.wastedCost])).toEqual([
      ["test", 1, 20, 2],
      ["infra", 2, 20, 0.2],
      ["cancelled", 1, 1, 0.1],
      ["unclassified", 1, 2, 0.02],
    ]);
  });

  it("attributes cost by retry count in ascending order", () => {
    const report = attributeCiCost(RUNS, OPTIONS);

    expect(report.byRetryCount.map((b) => [b.retries, b.runs, b.minutes, b.wastedMinutes])).toEqual([
      [0, 3, 32, 30],
      [1, 2, 11, 11],
      [2, 1, 11, 0],
    ]);
  });

  it("ranks wasted-minute clusters by workflow, job and failure class", () => {
    const report = attributeCiCost(RUNS, OPTIONS);

    expect(report.topWastedClusters).toEqual([
      { workflow: "release", job: "build", failureClass: "test", occurrences: 1, wastedMinutes: 20, wastedCost: 2, maxRetries: 0 },
      { workflow: "ci", job: "test", failureClass: "infra", occurrences: 2, wastedMinutes: 20, wastedCost: 0.2, maxRetries: 1 },
      { workflow: "release", job: "build", failureClass: "cancelled", occurrences: 1, wastedMinutes: 1, wastedCost: 0.1, maxRetries: 1 },
    ]);
  });

  it("breaks cluster ties by occurrences and then by name", () => {
    const runs: CiJobRun[] = [
      { workflow: "b", job: "x", durationSeconds: 60, outcome: "failure", failureClass: "infra" },
      { workflow: "a", job: "y", durationSeconds: 60, outcome: "failure", failureClass: "infra" },
      { workflow: "a", job: "x", durationSeconds: 60, outcome: "failure", failureClass: "test" },
      { workflow: "a", job: "x", durationSeconds: 60, outcome: "failure", failureClass: "infra" },
      { workflow: "c", job: "z", durationSeconds: 30, outcome: "failure", failureClass: "infra" },
      { workflow: "c", job: "z", durationSeconds: 30, outcome: "failure", failureClass: "infra" },
    ];

    const clusters = attributeCiCost(runs).topWastedClusters;

    expect(clusters.map((c) => `${c.workflow}/${c.job}/${c.failureClass}`)).toEqual([
      "c/z/infra",
      "a/x/infra",
      "a/x/test",
      "a/y/infra",
      "b/x/infra",
    ]);
  });

  it("limits clusters to topClusters", () => {
    expect(attributeCiCost(RUNS, { ...OPTIONS, topClusters: 1 }).topWastedClusters).toHaveLength(1);
    expect(attributeCiCost(RUNS, { ...OPTIONS, topClusters: 0 }).topWastedClusters).toEqual([]);
  });

  it("produces identical reports regardless of input order", () => {
    const forward = attributeCiCost(RUNS, OPTIONS);
    const reversed = attributeCiCost([...RUNS].reverse(), OPTIONS);

    expect(reversed).toEqual(forward);
    expect(formatCiCostTable(reversed)).toBe(formatCiCostTable(forward));
  });

  it("sums fractional rates exactly", () => {
    const runs: CiJobRun[] = Array.from({ length: 10 }, () => ({
      workflow: "ci",
      job: "test",
      durationSeconds: 60,
      outcome: "success" as const,
    }));

    expect(attributeCiCost(runs, { defaultRatePerMinute: 0.1 }).totals.cost).toBe(1);
  });

  it("uses the default rate of $0.008 per minute and attempt 1", () => {
    const report = attributeCiCost([{ workflow: "ci", job: "test", durationSeconds: 1, outcome: "success" }]);

    expect(report.totals).toMatchObject({ minutes: 1, cost: 0.008, wastedMinutes: 0 });
    expect(report.byRetryCount.map((b) => b.retries)).toEqual([0]);
  });

  it("falls back to the default rate for unknown runners", () => {
    const report = attributeCiCost(
      [{ workflow: "ci", job: "test", durationSeconds: 60, outcome: "success", runner: "windows" }],
      OPTIONS,
    );

    expect(report.totals.cost).toBe(0.01);
  });

  it("bills a zero-second run as zero minutes", () => {
    const report = attributeCiCost([{ workflow: "ci", job: "noop", durationSeconds: 0, outcome: "failure" }]);

    expect(report.totals).toMatchObject({ runs: 1, wastedRuns: 1, minutes: 0, cost: 0 });
  });

  it("returns empty attribution for no runs", () => {
    const report = attributeCiCost([]);

    expect(report).toEqual({
      totals: { runs: 0, wastedRuns: 0, minutes: 0, cost: 0, wastedMinutes: 0, wastedCost: 0 },
      byWorkflow: [],
      byJob: [],
      byFailureClass: [],
      byRetryCount: [],
      topWastedClusters: [],
    });
  });

  it("does not mutate its input", () => {
    const runs = structuredClone(RUNS);
    attributeCiCost(runs, OPTIONS);

    expect(runs).toEqual(RUNS);
  });

  it("rejects invalid durations, attempts, rates and limits", () => {
    const run: CiJobRun = { workflow: "ci", job: "test", durationSeconds: 60, outcome: "success" };

    expect(() => attributeCiCost([{ ...run, durationSeconds: -1 }])).toThrow(RangeError);
    expect(() => attributeCiCost([{ ...run, durationSeconds: Number.NaN }])).toThrow(RangeError);
    expect(() => attributeCiCost([{ ...run, attempt: 0 }])).toThrow(RangeError);
    expect(() => attributeCiCost([{ ...run, attempt: 1.5 }])).toThrow(RangeError);
    expect(() => attributeCiCost([run], { defaultRatePerMinute: -0.01 })).toThrow(RangeError);
    expect(() => attributeCiCost([{ ...run, runner: "gpu" }], { ratesPerMinute: { gpu: Infinity } })).toThrow(
      RangeError,
    );
    expect(() => attributeCiCost([run], { topClusters: -1 })).toThrow(RangeError);
    expect(() => attributeCiCost([run], { topClusters: 2.5 })).toThrow(RangeError);
  });
});

describe("formatCiCostTable", () => {
  it("renders totals and one table per dimension", () => {
    const output = formatCiCostTable(attributeCiCost(RUNS, OPTIONS));

    expect(output.startsWith("## CI cost attribution\n\n")).toBe(true);
    expect(output).toContain("**Total:** 6 runs, 54 min, $2.43 (wasted: 41 min, $2.30)");
    for (const title of ["By workflow", "By job", "By failure class", "By retry count", "Top wasted-minute clusters"]) {
      expect(output).toContain(`### ${title}\n\n|`);
    }
    expect(output).toContain(
      "| Workflow | Runs | Wasted runs | Minutes |  Cost | Wasted minutes | Wasted cost |\n" +
        "| :------- | ---: | ----------: | ------: | ----: | -------------: | ----------: |\n" +
        "| release  |    2 |           2 |      21 | $2.10 |             21 |       $2.10 |\n" +
        "| ci       |    4 |           2 |      33 | $0.33 |             20 |       $0.20 |",
    );
    expect(output).toContain("| release  | build | test          |           1 |             20 |       $2.00 |           0 |");
    expect(output.endsWith("\n")).toBe(false);
  });

  it("escapes pipes in names", () => {
    const output = formatCiCostTable(
      attributeCiCost([{ workflow: "a|b", job: "test", durationSeconds: 60, outcome: "success" }]),
    );

    expect(output).toContain("a\\|b");
  });

  it("renders placeholders for an empty report", () => {
    const output = formatCiCostTable(attributeCiCost([]));

    expect(output).toBe(
      [
        "## CI cost attribution\n\n**Total:** 0 runs, 0 min, $0.00 (wasted: 0 min, $0.00)",
        "### By workflow\n\n_None._",
        "### By job\n\n_None._",
        "### By failure class\n\n_None._",
        "### By retry count\n\n_None._",
        "### Top wasted-minute clusters\n\n_None._",
      ].join("\n\n"),
    );
  });
});
