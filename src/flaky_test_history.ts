// Deterministic rolling JSONL test-history tracker.
//
// History is stored as JSON Lines, one record per test per CI run, in
// chronological order (oldest first). Only the most recent `maxRuns` distinct
// runs are retained. Current failures are classified against that history to
// tell chronic flakes apart from brand-new regressions introduced by a PR.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies, performs no I/O and never mutates its inputs. The same input
// always produces the same output.

export type TestOutcome = "pass" | "fail";

export interface TestHistoryRecord {
  runId: string;
  testId: string;
  outcome: TestOutcome;
}

export interface TestRunResult {
  testId: string;
  outcome: TestOutcome;
}

export type FailureVerdict = "new_regression" | "chronic_flake" | "chronic_failure";

export interface FailureClassification {
  testId: string;
  verdict: FailureVerdict;
  /** Number of historical runs recorded for this test. */
  sampleSize: number;
  /** Number of those historical runs that failed. */
  failures: number;
  /** failures / sampleSize; 0 when there is no history. */
  failureRate: number;
}

export interface ClassifyOptions {
  /** Minimum historical runs before a failure can be blamed on history. */
  minSamples?: number;
  /** Failure rate at or above which a test counts as a chronic flake. */
  flakeThreshold?: number;
  /** Failure rate at or above which a test counts as chronically failing. */
  failureThreshold?: number;
}

export const DEFAULT_MAX_RUNS = 50;
export const DEFAULT_MIN_SAMPLES = 5;
export const DEFAULT_FLAKE_THRESHOLD = 0.1;
export const DEFAULT_FAILURE_THRESHOLD = 1;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertRate(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be a number between 0 and 1, got ${value}`);
  }
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function toRecord(value: unknown, lineNumber: number): TestHistoryRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SyntaxError(`Line ${lineNumber}: expected a JSON object`);
  }
  const { runId, testId, outcome } = value as Record<string, unknown>;
  if (!isNonEmptyString(runId)) {
    throw new SyntaxError(`Line ${lineNumber}: "runId" must be a non-empty string`);
  }
  if (!isNonEmptyString(testId)) {
    throw new SyntaxError(`Line ${lineNumber}: "testId" must be a non-empty string`);
  }
  if (outcome !== "pass" && outcome !== "fail") {
    throw new SyntaxError(
      `Line ${lineNumber}: "outcome" must be "pass" or "fail", got ${JSON.stringify(outcome)}`,
    );
  }
  return { runId, testId, outcome };
}

/** Parses JSONL history text. Blank lines are ignored; CRLF is accepted. */
export function parseHistoryJsonl(text: string): TestHistoryRecord[] {
  const records: TestHistoryRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new SyntaxError(`Line ${i + 1}: invalid JSON`);
    }
    records.push(toRecord(value, i + 1));
  }
  return records;
}

/** Serializes history as JSONL with a stable key order and trailing newline. */
export function serializeHistoryJsonl(records: readonly TestHistoryRecord[]): string {
  return records
    .map(({ runId, testId, outcome }) => `${JSON.stringify({ runId, testId, outcome })}\n`)
    .join("");
}

/**
 * Appends one run's results and trims the history to the most recent
 * `maxRuns` distinct runs. Results within the run are sorted by testId so the
 * output does not depend on reporter ordering.
 */
export function appendRun(
  history: readonly TestHistoryRecord[],
  runId: string,
  results: readonly TestRunResult[],
  options?: { maxRuns?: number },
): TestHistoryRecord[] {
  const maxRuns = options?.maxRuns ?? DEFAULT_MAX_RUNS;
  assertPositiveInteger("maxRuns", maxRuns);
  if (!isNonEmptyString(runId)) {
    throw new TypeError("runId must be a non-empty string");
  }
  if (history.some((record) => record.runId === runId)) {
    throw new Error(`Run ${JSON.stringify(runId)} is already recorded in the history`);
  }

  const seenTestIds = new Set<string>();
  for (const { testId, outcome } of results) {
    if (!isNonEmptyString(testId)) {
      throw new TypeError("testId must be a non-empty string");
    }
    if (outcome !== "pass" && outcome !== "fail") {
      throw new TypeError(
        `Invalid outcome for test ${JSON.stringify(testId)}: expected "pass" or "fail", got ${JSON.stringify(outcome)}`,
      );
    }
    if (seenTestIds.has(testId)) {
      throw new Error(`Duplicate result for test ${JSON.stringify(testId)} in run ${JSON.stringify(runId)}`);
    }
    seenTestIds.add(testId);
  }

  const appended = [...results]
    .sort((a, b) => compareCodeUnits(a.testId, b.testId))
    .map(({ testId, outcome }) => ({ runId, testId, outcome }));
  const combined = [...history, ...appended];

  const runOrder: string[] = [];
  const seenRunIds = new Set<string>();
  for (const record of combined) {
    if (!seenRunIds.has(record.runId)) {
      seenRunIds.add(record.runId);
      runOrder.push(record.runId);
    }
  }
  const keptRunIds = new Set(runOrder.slice(-maxRuns));
  return combined.filter((record) => keptRunIds.has(record.runId));
}

/**
 * Classifies the current failures against the recorded history. A failure is
 * a `new_regression` unless the test has at least `minSamples` historical runs
 * and its historical failure rate reaches `flakeThreshold`; reaching
 * `failureThreshold` makes it a `chronic_failure` instead of a flake.
 * Results are deduplicated and sorted by testId.
 */
export function classifyFailures(
  history: readonly TestHistoryRecord[],
  failingTestIds: readonly string[],
  options?: ClassifyOptions,
): FailureClassification[] {
  const minSamples = options?.minSamples ?? DEFAULT_MIN_SAMPLES;
  const flakeThreshold = options?.flakeThreshold ?? DEFAULT_FLAKE_THRESHOLD;
  const failureThreshold = options?.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  assertPositiveInteger("minSamples", minSamples);
  assertRate("flakeThreshold", flakeThreshold);
  assertRate("failureThreshold", failureThreshold);
  if (flakeThreshold > failureThreshold) {
    throw new RangeError("flakeThreshold must not exceed failureThreshold");
  }

  const statsByTestId = new Map<string, { sampleSize: number; failures: number }>();
  for (const record of history) {
    let stats = statsByTestId.get(record.testId);
    if (stats === undefined) {
      stats = { sampleSize: 0, failures: 0 };
      statsByTestId.set(record.testId, stats);
    }
    stats.sampleSize += 1;
    if (record.outcome === "fail") stats.failures += 1;
  }

  const uniqueTestIds = [...new Set(failingTestIds)].sort(compareCodeUnits);
  return uniqueTestIds.map((testId) => {
    const sampleSize = statsByTestId.get(testId)?.sampleSize ?? 0;
    const failures = statsByTestId.get(testId)?.failures ?? 0;
    const failureRate = sampleSize === 0 ? 0 : failures / sampleSize;

    let verdict: FailureVerdict = "new_regression";
    if (sampleSize >= minSamples && failures > 0) {
      if (failureRate >= failureThreshold) {
        verdict = "chronic_failure";
      } else if (failureRate >= flakeThreshold) {
        verdict = "chronic_flake";
      }
    }
    return { testId, verdict, sampleSize, failures, failureRate };
  });
}
