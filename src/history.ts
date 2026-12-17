// Deterministic base-history flake assessment.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and treats the supplied history as read-only. The same input
// always produces the same output.

export interface HistoryRun {
  testId: string;
  passed: boolean;
  runId: string;
}

export interface FlakeAssessment {
  testId: string;
  verdict: "new_regression" | "known_flake" | "persistent_base_failure";
  baseFailRate: number;
  sampleSize: number;
}

const DEFAULT_FLAKE_THRESHOLD = 0.05;
const DEFAULT_PERSISTENT_THRESHOLD = 0.9;

interface FailureStats {
  sampleSize: number;
  failures: number;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assessOne(
  testId: string,
  stats: FailureStats | undefined,
  flakeThreshold: number,
  persistentThreshold: number,
): FlakeAssessment {
  const sampleSize = stats?.sampleSize ?? 0;
  const failures = stats?.failures ?? 0;
  const baseFailRate = sampleSize === 0 ? 0 : failures / sampleSize;

  let verdict: FlakeAssessment["verdict"] = "new_regression";
  if (sampleSize > 0) {
    // Persistent takes precedence when both thresholds match.
    if (baseFailRate >= persistentThreshold) {
      verdict = "persistent_base_failure";
    } else if (baseFailRate >= flakeThreshold) {
      verdict = "known_flake";
    }
  }

  return { testId, verdict, baseFailRate, sampleSize };
}

export function assessAgainstHistory(
  failingTestIds: readonly string[],
  baseRuns: readonly HistoryRun[],
  options?: { flakeThreshold?: number; persistentThreshold?: number },
): FlakeAssessment[] {
  const flakeThreshold = options?.flakeThreshold ?? DEFAULT_FLAKE_THRESHOLD;
  const persistentThreshold =
    options?.persistentThreshold ?? DEFAULT_PERSISTENT_THRESHOLD;

  const statsByTestId = new Map<string, FailureStats>();
  for (const run of baseRuns) {
    let stats = statsByTestId.get(run.testId);
    if (stats === undefined) {
      stats = { sampleSize: 0, failures: 0 };
      statsByTestId.set(run.testId, stats);
    }
    stats.sampleSize += 1;
    if (!run.passed) stats.failures += 1;
  }

  const uniqueTestIds = [...new Set(failingTestIds)];
  uniqueTestIds.sort(compareCodeUnits);

  return uniqueTestIds.map((testId) =>
    assessOne(
      testId,
      statsByTestId.get(testId),
      flakeThreshold,
      persistentThreshold,
    ),
  );
}