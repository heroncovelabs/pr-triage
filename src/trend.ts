// Deterministic failure-trend analysis across a sequence of CI runs.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and treats the supplied runs as read-only. Runs are expected
// in chronological order (oldest first). A run passes when it has no failing
// tests. The same input always produces the same output.

export interface TrendRun {
  runId: string;
  /** Identifiers of the tests that failed in this run; empty when it passed. */
  failingTests: readonly string[];
}

export type TrendDirection = "improving" | "degrading" | "stable";

export interface FailingTestCount {
  testId: string;
  /** Number of runs in which the test failed (counted once per run). */
  failures: number;
}

export interface TrendReport {
  totalRuns: number;
  /** passing runs / total runs; 0 when there are no runs. */
  overallPassRate: number;
  /** Pass rate of the window ending at each run, aligned with the input. */
  rollingPassRates: number[];
  /** Pass rate of the most recent window; 0 when there are no runs. */
  recentPassRate: number;
  /** Pass rate of the window preceding the most recent one; null if absent. */
  previousPassRate: number | null;
  direction: TrendDirection;
  /** Most frequently failing tests, by failures desc then testId asc. */
  topFailingTests: FailingTestCount[];
}

export interface TrendOptions {
  /** Number of runs per rolling window. */
  window?: number;
  /** Maximum number of entries in topFailingTests. */
  topN?: number;
  /** Minimum pass-rate change between windows to leave "stable". */
  tolerance?: number;
}

export const DEFAULT_WINDOW = 5;
export const DEFAULT_TOP_N = 5;
export const DEFAULT_TOLERANCE = 0.05;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function passRate(passed: readonly boolean[]): number {
  if (passed.length === 0) return 0;
  return passed.filter(Boolean).length / passed.length;
}

function requirePositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

function classifyDirection(
  recent: number,
  previous: number | null,
  tolerance: number,
): TrendDirection {
  if (previous === null) return "stable";
  const delta = recent - previous;
  if (delta > tolerance) return "improving";
  if (delta < -tolerance) return "degrading";
  return "stable";
}

function countFailures(runs: readonly TrendRun[], topN: number): FailingTestCount[] {
  const counts = new Map<string, number>();
  for (const run of runs) {
    for (const testId of new Set(run.failingTests)) {
      counts.set(testId, (counts.get(testId) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([testId, failures]) => ({ testId, failures }))
    .sort((a, b) => b.failures - a.failures || compareCodeUnits(a.testId, b.testId))
    .slice(0, topN);
}

export function computeFailureTrend(
  runs: readonly TrendRun[],
  options?: TrendOptions,
): TrendReport {
  const window = options?.window ?? DEFAULT_WINDOW;
  const topN = options?.topN ?? DEFAULT_TOP_N;
  const tolerance = options?.tolerance ?? DEFAULT_TOLERANCE;
  requirePositiveInteger("window", window);
  requirePositiveInteger("topN", topN);
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError(`tolerance must be a non-negative number, got ${tolerance}`);
  }

  const passed = runs.map((run) => run.failingTests.length === 0);
  const rollingPassRates = passed.map((_, i) =>
    passRate(passed.slice(Math.max(0, i + 1 - window), i + 1)),
  );

  const recentStart = Math.max(0, passed.length - window);
  const previous = passed.slice(Math.max(0, recentStart - window), recentStart);
  const recentPassRate = passRate(passed.slice(recentStart));
  const previousPassRate = previous.length === 0 ? null : passRate(previous);

  return {
    totalRuns: runs.length,
    overallPassRate: passRate(passed),
    rollingPassRates,
    recentPassRate,
    previousPassRate,
    direction: classifyDirection(recentPassRate, previousPassRate, tolerance),
    topFailingTests: countFailures(runs, topN),
  };
}
