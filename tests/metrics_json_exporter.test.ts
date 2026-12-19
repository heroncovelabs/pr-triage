import { describe, expect, it } from "vitest";
import {
  METRICS_SCHEMA_VERSION,
  buildMetricsDocument,
  escapeLabelValue,
  exportMetricsJson,
  exportMetricsPrometheus,
  validateLabelName,
} from "../src/metrics_json_exporter.js";
import type { MetricsSnapshot } from "../src/metrics_json_exporter.js";

const SNAPSHOT: MetricsSnapshot = {
  triage: { findingsByCategory: { test: 3, infra: 1, compile: 2 } },
  flakyTests: [
    { testId: "tests/b.test.ts > retries", runs: 10, flakyRuns: 3 },
    { testId: "tests/a.test.ts > boots", runs: 5, flakyRuns: 0 },
  ],
  ciCost: [
    { workflow: "release", job: "build", minutes: 21, cost: 2.1, wastedMinutes: 20, wastedCost: 2 },
    { workflow: "ci", job: "test", minutes: 31, cost: 0.31, wastedMinutes: 20, wastedCost: 0.2 },
    { workflow: "ci", job: "lint", minutes: 2, cost: 0.02, wastedMinutes: 0, wastedCost: 0 },
  ],
  mergeWithoutRepair: { acceptedPrs: 3, mergedWithoutRepairPrs: 2 },
  labels: { repo: "acme/widgets" },
};

const EMPTY: MetricsSnapshot = {
  triage: { findingsByCategory: {} },
  flakyTests: [],
  ciCost: [],
  mergeWithoutRepair: { acceptedPrs: 0, mergedWithoutRepairPrs: 0 },
};

describe("buildMetricsDocument", () => {
  it("produces a versioned document with sorted collections and derived rates", () => {
    const doc = buildMetricsDocument(SNAPSHOT);

    expect(doc.schemaVersion).toBe(METRICS_SCHEMA_VERSION);
    expect(doc.labels).toEqual({ repo: "acme/widgets" });
    expect(doc.triage).toEqual({
      totalFindings: 6,
      byCategory: [
        { category: "compile", count: 2 },
        { category: "infra", count: 1 },
        { category: "test", count: 3 },
      ],
    });
    expect(doc.flaky).toEqual({
      totalRuns: 15,
      totalFlakyRuns: 3,
      flakyRate: 0.2,
      tests: [
        { testId: "tests/a.test.ts > boots", runs: 5, flakyRuns: 0, flakyRate: 0 },
        { testId: "tests/b.test.ts > retries", runs: 10, flakyRuns: 3, flakyRate: 0.3 },
      ],
    });
    expect(doc.ciCost.jobs.map((j) => `${j.workflow}/${j.job}`)).toEqual([
      "ci/lint",
      "ci/test",
      "release/build",
    ]);
    expect(doc.ciCost.totals).toEqual({ minutes: 54, cost: 2.43, wastedMinutes: 40, wastedCost: 2.2 });
    expect(doc.mergeWithoutRepair).toEqual({ acceptedPrs: 3, mergedWithoutRepairPrs: 2, rate: 0.666667 });
  });

  it("reports zero rates for an empty snapshot", () => {
    expect(buildMetricsDocument(EMPTY)).toEqual({
      schemaVersion: "1.0",
      labels: {},
      triage: { totalFindings: 0, byCategory: [] },
      flaky: { totalRuns: 0, totalFlakyRuns: 0, flakyRate: 0, tests: [] },
      ciCost: { totals: { minutes: 0, cost: 0, wastedMinutes: 0, wastedCost: 0 }, jobs: [] },
      mergeWithoutRepair: { acceptedPrs: 0, mergedWithoutRepairPrs: 0, rate: 0 },
    });
  });

  it("does not mutate its input", () => {
    const before = JSON.stringify(SNAPSHOT);
    buildMetricsDocument(SNAPSHOT);
    expect(JSON.stringify(SNAPSHOT)).toBe(before);
  });

  it("rejects invalid counts and amounts", () => {
    const withTriage = (count: number): MetricsSnapshot => ({
      ...EMPTY,
      triage: { findingsByCategory: { test: count } },
    });
    expect(() => buildMetricsDocument(withTriage(-1))).toThrow(RangeError);
    expect(() => buildMetricsDocument(withTriage(1.5))).toThrow(RangeError);
    expect(() => buildMetricsDocument(withTriage(Number.NaN))).toThrow(RangeError);

    const job = { workflow: "ci", job: "test", minutes: 1, cost: 1, wastedMinutes: 0, wastedCost: 0 };
    expect(() =>
      buildMetricsDocument({ ...EMPTY, ciCost: [{ ...job, cost: Number.POSITIVE_INFINITY }] }),
    ).toThrow(RangeError);
    expect(() => buildMetricsDocument({ ...EMPTY, ciCost: [{ ...job, wastedMinutes: 2 }] })).toThrow(
      /exceeds/,
    );
  });

  it("rejects inconsistent ratios", () => {
    expect(() =>
      buildMetricsDocument({ ...EMPTY, flakyTests: [{ testId: "t", runs: 1, flakyRuns: 2 }] }),
    ).toThrow(/flakyRuns exceeds runs/);
    expect(() =>
      buildMetricsDocument({ ...EMPTY, mergeWithoutRepair: { acceptedPrs: 1, mergedWithoutRepairPrs: 2 } }),
    ).toThrow(/exceeds acceptedPrs/);
  });

  it("rejects duplicates and empty identifiers", () => {
    const test = { testId: "t", runs: 1, flakyRuns: 0 };
    expect(() => buildMetricsDocument({ ...EMPTY, flakyTests: [test, test] })).toThrow(/Duplicate/);
    const job = { workflow: "ci", job: "test", minutes: 1, cost: 1, wastedMinutes: 0, wastedCost: 0 };
    expect(() => buildMetricsDocument({ ...EMPTY, ciCost: [job, { ...job }] })).toThrow(/Duplicate/);
    expect(() => buildMetricsDocument({ ...EMPTY, flakyTests: [{ ...test, testId: "" }] })).toThrow(
      TypeError,
    );
    expect(() =>
      buildMetricsDocument({ ...EMPTY, triage: { findingsByCategory: { "": 1 } } }),
    ).toThrow(TypeError);
  });

  it("rejects invalid, reserved and colliding constant label names", () => {
    expect(() => buildMetricsDocument({ ...EMPTY, labels: { "bad-name": "x" } })).toThrow(TypeError);
    expect(() => buildMetricsDocument({ ...EMPTY, labels: { __name__: "x" } })).toThrow(TypeError);
    expect(() => buildMetricsDocument({ ...EMPTY, labels: { job: "x" } })).toThrow(/built-in/);
  });
});

describe("exportMetricsJson", () => {
  it("is byte-identical regardless of input ordering", () => {
    const shuffled: MetricsSnapshot = {
      ...SNAPSHOT,
      triage: { findingsByCategory: { compile: 2, test: 3, infra: 1 } },
      flakyTests: [...SNAPSHOT.flakyTests].reverse(),
      ciCost: [...SNAPSHOT.ciCost].reverse(),
    };
    expect(exportMetricsJson(shuffled)).toBe(exportMetricsJson(SNAPSHOT));
  });

  it("emits pretty-printed JSON with a trailing newline that round-trips", () => {
    const json = exportMetricsJson(EMPTY);
    expect(json.endsWith("}\n")).toBe(true);
    expect(json.startsWith('{\n  "schemaVersion": "1.0",')).toBe(true);
    expect(JSON.parse(json)).toEqual(buildMetricsDocument(EMPTY));
  });
});

describe("escapeLabelValue / validateLabelName", () => {
  it("escapes backslashes, double quotes and newlines only", () => {
    expect(escapeLabelValue('a\\b"c\nd\te')).toBe('a\\\\b\\"c\\nd\te');
    expect(escapeLabelValue("plain ünïcode")).toBe("plain ünïcode");
  });

  it("accepts legal label names and rejects illegal ones", () => {
    expect(() => validateLabelName("repo_name1")).not.toThrow();
    expect(() => validateLabelName("_private")).not.toThrow();
    for (const name of ["", "1abc", "a-b", "a.b", "__reserved"]) {
      expect(() => validateLabelName(name)).toThrow(TypeError);
    }
  });
});

describe("exportMetricsPrometheus", () => {
  it("renders the full exposition with constant labels merged and sorted", () => {
    const text = exportMetricsPrometheus({
      ...SNAPSHOT,
      ciCost: [SNAPSHOT.ciCost[2]],
      flakyTests: [SNAPSHOT.flakyTests[0]],
      triage: { findingsByCategory: { infra: 1 } },
    });
    expect(text).toBe(
      [
        "# HELP pr_triage_findings_total Total triage findings.",
        "# TYPE pr_triage_findings_total gauge",
        'pr_triage_findings_total{repo="acme/widgets"} 1',
        "# HELP pr_triage_findings Triage findings per failure category.",
        "# TYPE pr_triage_findings gauge",
        'pr_triage_findings{category="infra",repo="acme/widgets"} 1',
        "# HELP pr_triage_flaky_rate Share of all test runs that were flaky.",
        "# TYPE pr_triage_flaky_rate gauge",
        'pr_triage_flaky_rate{repo="acme/widgets"} 0.3',
        "# HELP pr_triage_test_runs Recorded runs per test.",
        "# TYPE pr_triage_test_runs gauge",
        'pr_triage_test_runs{repo="acme/widgets",test="tests/b.test.ts > retries"} 10',
        "# HELP pr_triage_test_flaky_runs Flaky runs per test.",
        "# TYPE pr_triage_test_flaky_runs gauge",
        'pr_triage_test_flaky_runs{repo="acme/widgets",test="tests/b.test.ts > retries"} 3',
        "# HELP pr_triage_test_flaky_rate Share of runs that were flaky per test.",
        "# TYPE pr_triage_test_flaky_rate gauge",
        'pr_triage_test_flaky_rate{repo="acme/widgets",test="tests/b.test.ts > retries"} 0.3',
        "# HELP pr_triage_ci_minutes Billed CI minutes per job.",
        "# TYPE pr_triage_ci_minutes gauge",
        'pr_triage_ci_minutes{job="lint",repo="acme/widgets",workflow="ci"} 2',
        "# HELP pr_triage_ci_cost CI cost per job.",
        "# TYPE pr_triage_ci_cost gauge",
        'pr_triage_ci_cost{job="lint",repo="acme/widgets",workflow="ci"} 0.02',
        "# HELP pr_triage_ci_wasted_minutes CI minutes spent on wasted runs per job.",
        "# TYPE pr_triage_ci_wasted_minutes gauge",
        'pr_triage_ci_wasted_minutes{job="lint",repo="acme/widgets",workflow="ci"} 0',
        "# HELP pr_triage_ci_wasted_cost CI cost spent on wasted runs per job.",
        "# TYPE pr_triage_ci_wasted_cost gauge",
        'pr_triage_ci_wasted_cost{job="lint",repo="acme/widgets",workflow="ci"} 0',
        "# HELP pr_triage_accepted_prs Accepted pull requests.",
        "# TYPE pr_triage_accepted_prs gauge",
        'pr_triage_accepted_prs{repo="acme/widgets"} 3',
        "# HELP pr_triage_merged_without_repair_prs Accepted pull requests merged without a repair round.",
        "# TYPE pr_triage_merged_without_repair_prs gauge",
        'pr_triage_merged_without_repair_prs{repo="acme/widgets"} 2',
        "# HELP pr_triage_merge_without_repair_rate Share of accepted pull requests merged without a repair round.",
        "# TYPE pr_triage_merge_without_repair_rate gauge",
        'pr_triage_merge_without_repair_rate{repo="acme/widgets"} 0.666667',
        "",
      ].join("\n"),
    );
  });

  it("omits label braces when no labels apply and keeps empty families", () => {
    const text = exportMetricsPrometheus(EMPTY);
    expect(text).toContain("\npr_triage_findings_total 0\n");
    expect(text).toContain("\npr_triage_merge_without_repair_rate 0\n");
    expect(text).toContain("# TYPE pr_triage_findings gauge\n# HELP pr_triage_flaky_rate");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("escapes hostile label values so every sample stays on one line", () => {
    const text = exportMetricsPrometheus({
      ...EMPTY,
      flakyTests: [{ testId: 'say "hi"\\\nbye', runs: 2, flakyRuns: 1 }],
      labels: { branch: "feat\nx" },
    });
    expect(text).toContain('pr_triage_test_runs{branch="feat\\nx",test="say \\"hi\\"\\\\\\nbye"} 2\n');
    for (const line of text.trimEnd().split("\n")) {
      expect(line).toMatch(/^(# (HELP|TYPE) |pr_triage_)/);
    }
  });

  it("is deterministic across repeated calls and input orderings", () => {
    const reversed = { ...SNAPSHOT, ciCost: [...SNAPSHOT.ciCost].reverse() };
    expect(exportMetricsPrometheus(reversed)).toBe(exportMetricsPrometheus(SNAPSHOT));
  });

  it("propagates validation errors", () => {
    expect(() => exportMetricsPrometheus({ ...EMPTY, labels: { "0bad": "x" } })).toThrow(TypeError);
  });
});
