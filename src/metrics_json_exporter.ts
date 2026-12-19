// Deterministic metrics export for PR triage dashboards.
//
// Serializes triage, flaky-rate, CI-cost and merge-without-repair metrics into
// a versioned JSON document and into the Prometheus text exposition format
// (version 0.0.4). Inputs are validated, collections are sorted by code units
// and derived ratios are rounded, so the same snapshot always yields
// byte-identical output regardless of input ordering.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies, performs no I/O and never mutates its inputs.

export const METRICS_SCHEMA_VERSION = "1.0";

export interface TriageMetrics {
  /** Finding counts keyed by failure category (e.g. "test", "infra"). */
  findingsByCategory: Readonly<Record<string, number>>;
}

export interface FlakyTestMetric {
  testId: string;
  runs: number;
  flakyRuns: number;
}

export interface CiCostMetric {
  workflow: string;
  job: string;
  minutes: number;
  cost: number;
  wastedMinutes: number;
  wastedCost: number;
}

export interface MergeWithoutRepairMetrics {
  acceptedPrs: number;
  mergedWithoutRepairPrs: number;
}

export interface MetricsSnapshot {
  triage: TriageMetrics;
  flakyTests: readonly FlakyTestMetric[];
  ciCost: readonly CiCostMetric[];
  mergeWithoutRepair: MergeWithoutRepairMetrics;
  /** Constant labels attached to every Prometheus sample and echoed in JSON. */
  labels?: Readonly<Record<string, string>>;
}

export interface MetricsJsonDocument {
  schemaVersion: string;
  labels: Record<string, string>;
  triage: {
    totalFindings: number;
    byCategory: { category: string; count: number }[];
  };
  flaky: {
    totalRuns: number;
    totalFlakyRuns: number;
    flakyRate: number;
    tests: { testId: string; runs: number; flakyRuns: number; flakyRate: number }[];
  };
  ciCost: {
    totals: { minutes: number; cost: number; wastedMinutes: number; wastedCost: number };
    jobs: CiCostMetric[];
  };
  mergeWithoutRepair: {
    acceptedPrs: number;
    mergedWithoutRepairPrs: number;
    rate: number;
  };
}

const METRIC_PREFIX = "pr_triage_";
const LABEL_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const BUILT_IN_LABELS: ReadonlySet<string> = new Set(["category", "test", "workflow", "job"]);

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Rounds to 6 decimal places to keep floating-point noise out of the output. */
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round(numerator / denominator);
}

function assertCount(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer, got ${value}`);
  }
}

function assertAmount(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${field} must be a finite non-negative number, got ${value}`);
  }
}

function assertNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
}

/** Throws unless `name` is a legal, non-reserved Prometheus label name. */
export function validateLabelName(name: string): void {
  if (!LABEL_NAME_PATTERN.test(name) || name.startsWith("__")) {
    throw new TypeError(`Invalid Prometheus label name: ${JSON.stringify(name)}`);
  }
}

/** Escapes a label value per the exposition format: backslash, quote, newline. */
export function escapeLabelValue(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`Label value must be a string, got ${typeof value}`);
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function normalizeLabels(labels: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of Object.keys(labels ?? {}).sort(compareCodeUnits)) {
    validateLabelName(name);
    if (BUILT_IN_LABELS.has(name)) {
      throw new TypeError(`Label name ${JSON.stringify(name)} collides with a built-in label`);
    }
    const value = labels![name];
    if (typeof value !== "string") {
      throw new TypeError(`Label ${JSON.stringify(name)} must have a string value`);
    }
    result[name] = value;
  }
  return result;
}

/** Builds the versioned, deterministically ordered metrics document. */
export function buildMetricsDocument(snapshot: MetricsSnapshot): MetricsJsonDocument {
  const labels = normalizeLabels(snapshot.labels);

  const byCategory = Object.keys(snapshot.triage.findingsByCategory)
    .sort(compareCodeUnits)
    .map((category) => {
      assertNonEmpty(category, "triage category");
      const count = snapshot.triage.findingsByCategory[category];
      assertCount(count, `triage.findingsByCategory[${JSON.stringify(category)}]`);
      return { category, count };
    });

  const seenTests = new Set<string>();
  const tests = snapshot.flakyTests
    .map((test) => {
      assertNonEmpty(test.testId, "flakyTests.testId");
      if (seenTests.has(test.testId)) {
        throw new Error(`Duplicate flaky test ${JSON.stringify(test.testId)}`);
      }
      seenTests.add(test.testId);
      assertCount(test.runs, `runs for ${JSON.stringify(test.testId)}`);
      assertCount(test.flakyRuns, `flakyRuns for ${JSON.stringify(test.testId)}`);
      if (test.flakyRuns > test.runs) {
        throw new RangeError(`flakyRuns exceeds runs for ${JSON.stringify(test.testId)}`);
      }
      return {
        testId: test.testId,
        runs: test.runs,
        flakyRuns: test.flakyRuns,
        flakyRate: ratio(test.flakyRuns, test.runs),
      };
    })
    .sort((a, b) => compareCodeUnits(a.testId, b.testId));
  const totalRuns = tests.reduce((sum, t) => sum + t.runs, 0);
  const totalFlakyRuns = tests.reduce((sum, t) => sum + t.flakyRuns, 0);

  const seenJobs = new Set<string>();
  const jobs = snapshot.ciCost
    .map((job) => {
      assertNonEmpty(job.workflow, "ciCost.workflow");
      assertNonEmpty(job.job, "ciCost.job");
      const key = JSON.stringify([job.workflow, job.job]);
      if (seenJobs.has(key)) throw new Error(`Duplicate CI cost entry ${key}`);
      seenJobs.add(key);
      for (const field of ["minutes", "cost", "wastedMinutes", "wastedCost"] as const) {
        assertAmount(job[field], `${field} for ${key}`);
      }
      if (job.wastedMinutes > job.minutes || job.wastedCost > job.cost) {
        throw new RangeError(`Wasted usage exceeds total usage for ${key}`);
      }
      return {
        workflow: job.workflow,
        job: job.job,
        minutes: job.minutes,
        cost: job.cost,
        wastedMinutes: job.wastedMinutes,
        wastedCost: job.wastedCost,
      };
    })
    .sort((a, b) => compareCodeUnits(a.workflow, b.workflow) || compareCodeUnits(a.job, b.job));
  const sumJobs = (field: "minutes" | "cost" | "wastedMinutes" | "wastedCost"): number =>
    round(jobs.reduce((sum, job) => sum + job[field], 0));

  const { acceptedPrs, mergedWithoutRepairPrs } = snapshot.mergeWithoutRepair;
  assertCount(acceptedPrs, "mergeWithoutRepair.acceptedPrs");
  assertCount(mergedWithoutRepairPrs, "mergeWithoutRepair.mergedWithoutRepairPrs");
  if (mergedWithoutRepairPrs > acceptedPrs) {
    throw new RangeError("mergedWithoutRepairPrs exceeds acceptedPrs");
  }

  return {
    schemaVersion: METRICS_SCHEMA_VERSION,
    labels,
    triage: {
      totalFindings: byCategory.reduce((sum, c) => sum + c.count, 0),
      byCategory,
    },
    flaky: {
      totalRuns,
      totalFlakyRuns,
      flakyRate: ratio(totalFlakyRuns, totalRuns),
      tests,
    },
    ciCost: {
      totals: {
        minutes: sumJobs("minutes"),
        cost: sumJobs("cost"),
        wastedMinutes: sumJobs("wastedMinutes"),
        wastedCost: sumJobs("wastedCost"),
      },
      jobs,
    },
    mergeWithoutRepair: {
      acceptedPrs,
      mergedWithoutRepairPrs,
      rate: ratio(mergedWithoutRepairPrs, acceptedPrs),
    },
  };
}

/** Serializes a snapshot as pretty-printed JSON with a trailing newline. */
export function exportMetricsJson(snapshot: MetricsSnapshot): string {
  return `${JSON.stringify(buildMetricsDocument(snapshot), null, 2)}\n`;
}

interface Sample {
  labels: Record<string, string>;
  value: number;
}

function formatLabels(labels: Record<string, string>): string {
  const names = Object.keys(labels).sort(compareCodeUnits);
  if (names.length === 0) return "";
  const pairs = names.map((name) => {
    validateLabelName(name);
    return `${name}="${escapeLabelValue(labels[name])}"`;
  });
  return `{${pairs.join(",")}}`;
}

function escapeHelp(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

/** Serializes a snapshot in the Prometheus text exposition format. */
export function exportMetricsPrometheus(snapshot: MetricsSnapshot): string {
  const doc = buildMetricsDocument(snapshot);
  const lines: string[] = [];
  const family = (name: string, help: string, samples: Sample[]): void => {
    const metric = `${METRIC_PREFIX}${name}`;
    lines.push(`# HELP ${metric} ${escapeHelp(help)}`, `# TYPE ${metric} gauge`);
    for (const sample of samples) {
      lines.push(`${metric}${formatLabels({ ...doc.labels, ...sample.labels })} ${sample.value}`);
    }
  };
  const single = (value: number): Sample[] => [{ labels: {}, value }];

  family("findings_total", "Total triage findings.", single(doc.triage.totalFindings));
  family(
    "findings",
    "Triage findings per failure category.",
    doc.triage.byCategory.map((c) => ({ labels: { category: c.category }, value: c.count })),
  );

  family("flaky_rate", "Share of all test runs that were flaky.", single(doc.flaky.flakyRate));
  family(
    "test_runs",
    "Recorded runs per test.",
    doc.flaky.tests.map((t) => ({ labels: { test: t.testId }, value: t.runs })),
  );
  family(
    "test_flaky_runs",
    "Flaky runs per test.",
    doc.flaky.tests.map((t) => ({ labels: { test: t.testId }, value: t.flakyRuns })),
  );
  family(
    "test_flaky_rate",
    "Share of runs that were flaky per test.",
    doc.flaky.tests.map((t) => ({ labels: { test: t.testId }, value: t.flakyRate })),
  );

  const jobSamples = (field: "minutes" | "cost" | "wastedMinutes" | "wastedCost"): Sample[] =>
    doc.ciCost.jobs.map((j) => ({ labels: { workflow: j.workflow, job: j.job }, value: j[field] }));
  family("ci_minutes", "Billed CI minutes per job.", jobSamples("minutes"));
  family("ci_cost", "CI cost per job.", jobSamples("cost"));
  family("ci_wasted_minutes", "CI minutes spent on wasted runs per job.", jobSamples("wastedMinutes"));
  family("ci_wasted_cost", "CI cost spent on wasted runs per job.", jobSamples("wastedCost"));

  family("accepted_prs", "Accepted pull requests.", single(doc.mergeWithoutRepair.acceptedPrs));
  family(
    "merged_without_repair_prs",
    "Accepted pull requests merged without a repair round.",
    single(doc.mergeWithoutRepair.mergedWithoutRepairPrs),
  );
  family(
    "merge_without_repair_rate",
    "Share of accepted pull requests merged without a repair round.",
    single(doc.mergeWithoutRepair.rate),
  );

  return `${lines.join("\n")}\n`;
}
