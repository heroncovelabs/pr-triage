// Deterministic cross-matrix failure summary for CI runs.
//
// Given the jobs of a CI matrix (e.g. os x node version) and the tests that
// failed in each, this module separates failures that happen everywhere from
// failures that are fully explained by a single matrix dimension (such as
// "only on windows-latest"). It has zero runtime dependencies, treats its
// input as read-only, and always produces the same output for the same input.

export interface MatrixJob {
  /** Matrix dimension values for this job, e.g. { os: "ubuntu-latest", node: "20" }. */
  matrix: Readonly<Record<string, string>>;
  /** Identifiers of the tests (or checks) that failed in this job. */
  failures: readonly string[];
}

/**
 * - universal: failed in every job of the matrix.
 * - dimension_specific: failed exactly in the jobs sharing certain values of
 *   one dimension (see `culprits`).
 * - unattributed: failed in some jobs, but no single dimension explains it
 *   (a combination of dimensions, or flakiness).
 */
export type FailureScope = "universal" | "dimension_specific" | "unattributed";

export interface MatrixCulprit {
  dimension: string;
  /** Sorted values of `dimension` whose jobs all failed; all other values all passed. */
  values: string[];
}

export interface MatrixFailure {
  test: string;
  scope: FailureScope;
  failedJobs: number;
  totalJobs: number;
  /** Dimensions that fully explain the failure; empty unless dimension_specific. */
  culprits: MatrixCulprit[];
}

export interface MatrixSummary {
  totalJobs: number;
  /** Jobs with at least one failure. */
  failedJobs: number;
  /** Every dimension seen, mapped to its sorted distinct values. */
  dimensions: Record<string, string[]>;
  /** One entry per failing test, sorted by test identifier. */
  failures: MatrixFailure[];
  universal: string[];
  dimensionSpecific: string[];
  unattributed: string[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

/**
 * Returns the sorted values of `dimension` whose jobs all failed, or null when
 * the dimension does not fully explain the failure (some value has both
 * passing and failing jobs, or some job lacks the dimension).
 */
function explainingValues(
  jobs: readonly MatrixJob[],
  failed: readonly boolean[],
  dimension: string,
): string[] | null {
  const outcomeByValue = new Map<string, boolean>();
  for (let i = 0; i < jobs.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(jobs[i].matrix, dimension)) return null;
    const value = jobs[i].matrix[dimension];
    const seen = outcomeByValue.get(value);
    if (seen !== undefined && seen !== failed[i]) return null;
    outcomeByValue.set(value, failed[i]);
  }
  const failingValues = [...outcomeByValue].filter(([, didFail]) => didFail).map(([value]) => value);
  return failingValues.sort(compareStrings);
}

export function summarizeMatrixRuns(jobs: readonly MatrixJob[]): MatrixSummary {
  const failureSets = jobs.map((job) => new Set(job.failures));

  const valuesByDimension = new Map<string, Set<string>>();
  for (const job of jobs) {
    for (const [dimension, value] of Object.entries(job.matrix)) {
      const values = valuesByDimension.get(dimension) ?? new Set<string>();
      values.add(value);
      valuesByDimension.set(dimension, values);
    }
  }
  const dimensionNames = sortedUnique(valuesByDimension.keys());
  const dimensions: Record<string, string[]> = {};
  for (const dimension of dimensionNames) {
    dimensions[dimension] = sortedUnique(valuesByDimension.get(dimension) ?? []);
  }

  const tests = sortedUnique(failureSets.flatMap((set) => [...set]));
  const failures = tests.map((test): MatrixFailure => {
    const failed = failureSets.map((set) => set.has(test));
    const failedJobs = failed.filter(Boolean).length;
    const base = { test, failedJobs, totalJobs: jobs.length };
    if (failedJobs === jobs.length) return { ...base, scope: "universal", culprits: [] };

    const culprits: MatrixCulprit[] = [];
    for (const dimension of dimensionNames) {
      const values = explainingValues(jobs, failed, dimension);
      if (values !== null) culprits.push({ dimension, values });
    }
    const scope = culprits.length > 0 ? "dimension_specific" : "unattributed";
    return { ...base, scope, culprits };
  });

  const testsWithScope = (scope: FailureScope): string[] =>
    failures.filter((failure) => failure.scope === scope).map((failure) => failure.test);

  return {
    totalJobs: jobs.length,
    failedJobs: failureSets.filter((set) => set.size > 0).length,
    dimensions,
    failures,
    universal: testsWithScope("universal"),
    dimensionSpecific: testsWithScope("dimension_specific"),
    unattributed: testsWithScope("unattributed"),
  };
}
