// Deterministic CI runner cost attribution.
//
// Attributes billable runner minutes and dollar cost to workflows, jobs,
// failure classes and retry counts, and ranks the failure clusters (same
// workflow, job and failure class) that waste the most minutes. Every job run
// is billed in whole minutes, rounded up, the way hosted CI runners bill. A run
// that did not succeed (failed or cancelled) counts as wasted. Zero runtime
// dependencies beyond sibling modules; inputs are treated as read-only and the
// same input always produces the same output, whatever the input order.

import { renderMarkdownTable } from "./markdown_table.js";

export type CiRunOutcome = "success" | "failure" | "cancelled";

export interface CiJobRun {
  workflow: string;
  job: string;
  /** Wall-clock duration of the job run in seconds. */
  durationSeconds: number;
  outcome: CiRunOutcome;
  /** Failure class of a non-successful run, e.g. "infra" or "test". */
  failureClass?: string;
  /** 1-based attempt number; attempt 1 is the original run. Default 1. */
  attempt?: number;
  /** Runner label used to look up a per-minute rate. */
  runner?: string;
}

export interface CiCostOptions {
  /** Dollar rate per minute for runners without an entry in `ratesPerMinute`. Default 0.008. */
  defaultRatePerMinute?: number;
  /** Dollar rate per minute keyed by runner label. */
  ratesPerMinute?: Readonly<Record<string, number>>;
  /** Maximum number of wasted-minute clusters to report. Default 5. */
  topClusters?: number;
}

export interface CiCostStats {
  runs: number;
  /** Runs that failed or were cancelled. */
  wastedRuns: number;
  minutes: number;
  cost: number;
  wastedMinutes: number;
  wastedCost: number;
}

export interface CiCostBucket extends CiCostStats {
  key: string;
}

export interface CiJobCostBucket extends CiCostStats {
  workflow: string;
  job: string;
}

export interface CiRetryCostBucket extends CiCostStats {
  /** Number of retries before this attempt (attempt - 1). */
  retries: number;
}

export interface CiWasteCluster {
  workflow: string;
  job: string;
  failureClass: string;
  occurrences: number;
  wastedMinutes: number;
  wastedCost: number;
  /** Highest retry count seen in the cluster. */
  maxRetries: number;
}

export interface CiCostReport {
  totals: CiCostStats;
  /** Sorted by cost, then minutes (both descending), then key. */
  byWorkflow: CiCostBucket[];
  /** Sorted by cost, then minutes (both descending), then workflow and job. */
  byJob: CiJobCostBucket[];
  /** Wasted runs only, sorted by wasted cost, then wasted minutes, then key. */
  byFailureClass: CiCostBucket[];
  /** Sorted by ascending retry count. */
  byRetryCount: CiRetryCostBucket[];
  /** Top clusters by wasted minutes, then wasted cost, occurrences, and names. */
  topWastedClusters: CiWasteCluster[];
}

const DEFAULT_RATE_PER_MINUTE = 0.008;
const DEFAULT_TOP_CLUSTERS = 5;
const UNCLASSIFIED = "unclassified";
const CANCELLED = "cancelled";
// Costs are accumulated in micro-dollars so sums do not depend on input order.
const MICROS_PER_DOLLAR = 1_000_000;

interface Accumulator {
  runs: number;
  wastedRuns: number;
  minutes: number;
  micros: number;
  wastedMinutes: number;
  wastedMicros: number;
}

interface PricedRun {
  run: CiJobRun;
  minutes: number;
  micros: number;
  wasted: boolean;
  retries: number;
  failureClass: string;
}

function emptyAccumulator(): Accumulator {
  return { runs: 0, wastedRuns: 0, minutes: 0, micros: 0, wastedMinutes: 0, wastedMicros: 0 };
}

function add(acc: Accumulator, priced: PricedRun): void {
  acc.runs += 1;
  acc.minutes += priced.minutes;
  acc.micros += priced.micros;
  if (priced.wasted) {
    acc.wastedRuns += 1;
    acc.wastedMinutes += priced.minutes;
    acc.wastedMicros += priced.micros;
  }
}

function toStats(acc: Accumulator): CiCostStats {
  return {
    runs: acc.runs,
    wastedRuns: acc.wastedRuns,
    minutes: acc.minutes,
    cost: acc.micros / MICROS_PER_DOLLAR,
    wastedMinutes: acc.wastedMinutes,
    wastedCost: acc.wastedMicros / MICROS_PER_DOLLAR,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function requireRate(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number, got ${value}`);
  }
  return value;
}

function priceRun(run: CiJobRun, index: number, options: CiCostOptions, defaultRate: number): PricedRun {
  if (!Number.isFinite(run.durationSeconds) || run.durationSeconds < 0) {
    throw new RangeError(`runs[${index}].durationSeconds must be a non-negative finite number, got ${run.durationSeconds}`);
  }
  const attempt = run.attempt ?? 1;
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`runs[${index}].attempt must be a positive integer, got ${attempt}`);
  }
  const ratesPerMinute = options.ratesPerMinute ?? {};
  const rate =
    run.runner !== undefined && Object.prototype.hasOwnProperty.call(ratesPerMinute, run.runner)
      ? requireRate(`ratesPerMinute[${run.runner}]`, ratesPerMinute[run.runner])
      : defaultRate;
  const minutes = Math.ceil(run.durationSeconds / 60);
  const wasted = run.outcome !== "success";
  return {
    run,
    minutes,
    micros: Math.round(minutes * rate * MICROS_PER_DOLLAR),
    wasted,
    retries: attempt - 1,
    failureClass: run.failureClass ?? (run.outcome === "cancelled" ? CANCELLED : UNCLASSIFIED),
  };
}

function accumulate<K>(map: Map<K, Accumulator>, key: K, priced: PricedRun): void {
  let acc = map.get(key);
  if (acc === undefined) {
    acc = emptyAccumulator();
    map.set(key, acc);
  }
  add(acc, priced);
}

function byCostThenMinutes(a: CiCostStats, b: CiCostStats): number {
  return b.cost - a.cost || b.minutes - a.minutes;
}

/**
 * Attribute CI runner minutes and dollar cost by workflow, job, failure class
 * and retry count, and rank the clusters that waste the most minutes.
 * Throws a RangeError on a negative or non-finite duration or rate, a
 * non-positive or fractional attempt, or an invalid `topClusters`.
 */
export function attributeCiCost(runs: readonly CiJobRun[], options: CiCostOptions = {}): CiCostReport {
  const defaultRate = requireRate("defaultRatePerMinute", options.defaultRatePerMinute ?? DEFAULT_RATE_PER_MINUTE);
  const topClusters = options.topClusters ?? DEFAULT_TOP_CLUSTERS;
  if (!Number.isInteger(topClusters) || topClusters < 0) {
    throw new RangeError(`topClusters must be a non-negative integer, got ${topClusters}`);
  }

  const totals = emptyAccumulator();
  const workflows = new Map<string, Accumulator>();
  const jobs = new Map<string, { workflow: string; job: string; acc: Accumulator }>();
  const failureClasses = new Map<string, Accumulator>();
  const retries = new Map<number, Accumulator>();
  const clusters = new Map<string, CiWasteCluster & { wastedMicros: number }>();

  runs.forEach((run, index) => {
    const priced = priceRun(run, index, options, defaultRate);
    add(totals, priced);
    accumulate(workflows, run.workflow, priced);
    accumulate(retries, priced.retries, priced);

    const jobKey = JSON.stringify([run.workflow, run.job]);
    let job = jobs.get(jobKey);
    if (job === undefined) {
      job = { workflow: run.workflow, job: run.job, acc: emptyAccumulator() };
      jobs.set(jobKey, job);
    }
    add(job.acc, priced);

    if (!priced.wasted) return;
    accumulate(failureClasses, priced.failureClass, priced);
    const clusterKey = JSON.stringify([run.workflow, run.job, priced.failureClass]);
    let cluster = clusters.get(clusterKey);
    if (cluster === undefined) {
      cluster = {
        workflow: run.workflow,
        job: run.job,
        failureClass: priced.failureClass,
        occurrences: 0,
        wastedMinutes: 0,
        wastedCost: 0,
        maxRetries: 0,
        wastedMicros: 0,
      };
      clusters.set(clusterKey, cluster);
    }
    cluster.occurrences += 1;
    cluster.wastedMinutes += priced.minutes;
    cluster.wastedMicros += priced.micros;
    cluster.maxRetries = Math.max(cluster.maxRetries, priced.retries);
  });

  const keyed = (map: Map<string, Accumulator>): CiCostBucket[] =>
    [...map].map(([key, acc]) => ({ key, ...toStats(acc) }));

  return {
    totals: toStats(totals),
    byWorkflow: keyed(workflows).sort((a, b) => byCostThenMinutes(a, b) || compareText(a.key, b.key)),
    byJob: [...jobs.values()]
      .map(({ workflow, job, acc }) => ({ workflow, job, ...toStats(acc) }))
      .sort(
        (a, b) => byCostThenMinutes(a, b) || compareText(a.workflow, b.workflow) || compareText(a.job, b.job),
      ),
    byFailureClass: keyed(failureClasses).sort(
      (a, b) =>
        b.wastedCost - a.wastedCost || b.wastedMinutes - a.wastedMinutes || compareText(a.key, b.key),
    ),
    byRetryCount: [...retries]
      .map(([count, acc]) => ({ retries: count, ...toStats(acc) }))
      .sort((a, b) => a.retries - b.retries),
    topWastedClusters: [...clusters.values()]
      .sort(
        (a, b) =>
          b.wastedMinutes - a.wastedMinutes ||
          b.wastedMicros - a.wastedMicros ||
          b.occurrences - a.occurrences ||
          compareText(a.workflow, b.workflow) ||
          compareText(a.job, b.job) ||
          compareText(a.failureClass, b.failureClass),
      )
      .slice(0, topClusters)
      .map(({ wastedMicros, ...cluster }) => ({ ...cluster, wastedCost: wastedMicros / MICROS_PER_DOLLAR })),
  };
}

function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

const STATS_HEADERS = ["Runs", "Wasted runs", "Minutes", "Cost", "Wasted minutes", "Wasted cost"];

function statsCells(stats: CiCostStats): (string | number)[] {
  return [stats.runs, stats.wastedRuns, stats.minutes, dollars(stats.cost), stats.wastedMinutes, dollars(stats.wastedCost)];
}

function table(
  title: string,
  keyHeaders: readonly string[],
  rows: readonly (readonly (string | number)[])[],
  headers: readonly string[] = STATS_HEADERS,
): string {
  if (rows.length === 0) return `### ${title}\n\n_None._`;
  const alignments = [
    ...keyHeaders.map(() => "left" as const),
    ...headers.map(() => "right" as const),
  ];
  return `### ${title}\n\n${renderMarkdownTable([...keyHeaders, ...headers], rows, alignments)}`;
}

/**
 * Render a cost report as markdown: a totals line followed by one table per
 * attribution dimension and the top wasted-minute clusters. Dollar amounts are
 * shown with two decimals; the output has no trailing newline.
 */
export function formatCiCostTable(report: CiCostReport): string {
  const { totals } = report;
  return [
    `## CI cost attribution\n\n` +
      `**Total:** ${totals.runs} runs, ${totals.minutes} min, ${dollars(totals.cost)} ` +
      `(wasted: ${totals.wastedMinutes} min, ${dollars(totals.wastedCost)})`,
    table("By workflow", ["Workflow"], report.byWorkflow.map((b) => [b.key, ...statsCells(b)])),
    table("By job", ["Workflow", "Job"], report.byJob.map((b) => [b.workflow, b.job, ...statsCells(b)])),
    table("By failure class", ["Failure class"], report.byFailureClass.map((b) => [b.key, ...statsCells(b)])),
    table("By retry count", ["Retries"], report.byRetryCount.map((b) => [String(b.retries), ...statsCells(b)])),
    table(
      "Top wasted-minute clusters",
      ["Workflow", "Job", "Failure class"],
      report.topWastedClusters.map((c) => [
        c.workflow,
        c.job,
        c.failureClass,
        c.occurrences,
        c.wastedMinutes,
        dollars(c.wastedCost),
        c.maxRetries,
      ]),
      ["Occurrences", "Wasted minutes", "Wasted cost", "Max retries"],
    ),
  ].join("\n\n");
}
