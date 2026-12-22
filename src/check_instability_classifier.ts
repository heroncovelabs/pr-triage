// Deterministic CI check instability classification.
//
// Each check's history is a set of run records identified by (runNumber,
// attempt). Only the most recent `rerunWindow` distinct runs are considered;
// attempts within a run are reruns of the same code. Records are ordered
// chronologically by (runNumber, attempt) and two signals are derived:
//   - transitions: pass <-> fail flips between consecutive attempts, and
//   - rerun flips: runs whose attempts disagree (same code, different result),
//     which is the strongest evidence of flakiness.
// A check with too few runs is "new". A check that never changes outcome, or
// changes fewer than `minTransitions` times without any rerun flip (a clean
// break or fix), is deterministic according to its latest outcome. Anything
// else is "flaky". Zero runtime dependencies; inputs are treated as read-only
// and the same input always produces the same output.

export type CheckOutcome = "pass" | "fail";

export interface CheckRunRecord {
  /** Check identifier, e.g. "ci / unit-tests". */
  check: string;
  /** Monotonic run number; larger is more recent. */
  runNumber: number;
  /** Attempt within the run (reruns increment it). Default 1. */
  attempt?: number;
  outcome: CheckOutcome;
}

export interface CheckInstabilityOptions {
  /** Number of most recent distinct runs per check to consider. Default 20. */
  rerunWindow?: number;
  /** Minimum distinct runs in the window before a check is classified. Default 3. */
  minRuns?: number;
  /** Transitions needed to call a check flaky when no rerun flipped. Default 2. */
  minTransitions?: number;
  /** Trailing streak of identical outcomes for a high-confidence deterministic label. Default 10. */
  highConfidenceStreak?: number;
}

export type CheckInstabilityClass =
  | "deterministic-pass"
  | "deterministic-fail"
  | "flaky"
  | "new";

export type CheckInstabilityConfidence = "high" | "medium" | "low";

export interface CheckInstabilityResult {
  check: string;
  classification: CheckInstabilityClass;
  confidence: CheckInstabilityConfidence;
  /** Distinct runs inside the window. */
  runs: number;
  /** Attempts (records) inside the window. */
  attempts: number;
  passes: number;
  fails: number;
  /** Outcome flips between consecutive attempts inside the window. */
  transitions: number;
  /** Runs inside the window whose attempts disagree. */
  rerunFlips: number;
  /** Consecutive most-recent attempts sharing the latest outcome. */
  trailingStreak: number;
  latestOutcome: CheckOutcome;
}

export interface InstabilityClassifier {
  readonly options: Readonly<Required<CheckInstabilityOptions>>;
  classify(history: readonly CheckRunRecord[]): CheckInstabilityResult[];
}

const DEFAULTS: Required<CheckInstabilityOptions> = {
  rerunWindow: 20,
  minRuns: 3,
  minTransitions: 2,
  highConfidenceStreak: 10,
};

interface Attempt {
  runNumber: number;
  attempt: number;
  outcome: CheckOutcome;
}

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

function resolveOptions(options: CheckInstabilityOptions): Required<CheckInstabilityOptions> {
  const resolved = { ...DEFAULTS, ...options };
  requirePositiveInteger("rerunWindow", resolved.rerunWindow);
  requirePositiveInteger("minRuns", resolved.minRuns);
  requirePositiveInteger("minTransitions", resolved.minTransitions);
  requirePositiveInteger("highConfidenceStreak", resolved.highConfidenceStreak);
  if (resolved.minRuns > resolved.rerunWindow) {
    throw new RangeError(
      `minRuns (${resolved.minRuns}) must not exceed rerunWindow (${resolved.rerunWindow})`,
    );
  }
  return resolved;
}

function groupByCheck(history: readonly CheckRunRecord[]): Map<string, Attempt[]> {
  const groups = new Map<string, Attempt[]>();
  const seen = new Set<string>();
  history.forEach((record, i) => {
    if (typeof record.check !== "string" || record.check === "") {
      throw new Error(`history[${i}]: check must be a non-empty string`);
    }
    if (!Number.isInteger(record.runNumber) || record.runNumber < 0) {
      throw new RangeError(
        `history[${i}]: runNumber must be a non-negative integer, got ${record.runNumber}`,
      );
    }
    const attempt = requirePositiveInteger(`history[${i}]: attempt`, record.attempt ?? 1);
    if (record.outcome !== "pass" && record.outcome !== "fail") {
      throw new Error(`history[${i}]: outcome must be "pass" or "fail", got ${String(record.outcome)}`);
    }
    const key = JSON.stringify([record.check, record.runNumber, attempt]);
    if (seen.has(key)) {
      throw new Error(
        `duplicate record: ${record.check} run ${record.runNumber} attempt ${attempt}`,
      );
    }
    seen.add(key);
    const attempts = groups.get(record.check) ?? [];
    attempts.push({ runNumber: record.runNumber, attempt, outcome: record.outcome });
    groups.set(record.check, attempts);
  });
  return groups;
}

function classifyCheck(
  check: string,
  allAttempts: Attempt[],
  options: Required<CheckInstabilityOptions>,
): CheckInstabilityResult {
  const sorted = [...allAttempts].sort((a, b) => a.runNumber - b.runNumber || a.attempt - b.attempt);
  const runNumbers = [...new Set(sorted.map((a) => a.runNumber))];
  const windowRuns = new Set(runNumbers.slice(-options.rerunWindow));
  const attempts = sorted.filter((a) => windowRuns.has(a.runNumber));

  let transitions = 0;
  for (let i = 1; i < attempts.length; i++) {
    if (attempts[i].outcome !== attempts[i - 1].outcome) transitions++;
  }

  const outcomesByRun = new Map<number, Set<CheckOutcome>>();
  for (const a of attempts) {
    const outcomes = outcomesByRun.get(a.runNumber) ?? new Set<CheckOutcome>();
    outcomes.add(a.outcome);
    outcomesByRun.set(a.runNumber, outcomes);
  }
  const rerunFlips = [...outcomesByRun.values()].filter((outcomes) => outcomes.size > 1).length;

  const latestOutcome = attempts[attempts.length - 1].outcome;
  let trailingStreak = 0;
  for (let i = attempts.length - 1; i >= 0 && attempts[i].outcome === latestOutcome; i--) {
    trailingStreak++;
  }

  const passes = attempts.filter((a) => a.outcome === "pass").length;
  const runs = windowRuns.size;

  let classification: CheckInstabilityClass;
  let confidence: CheckInstabilityConfidence;
  if (runs < options.minRuns) {
    classification = "new";
    confidence = "low";
  } else if (rerunFlips > 0 || transitions >= options.minTransitions) {
    classification = "flaky";
    confidence =
      rerunFlips > 0 || transitions >= 2 * options.minTransitions ? "high" : "medium";
  } else {
    classification = latestOutcome === "pass" ? "deterministic-pass" : "deterministic-fail";
    confidence =
      trailingStreak >= options.highConfidenceStreak
        ? "high"
        : trailingStreak >= options.minRuns
          ? "medium"
          : "low";
  }

  return {
    check,
    classification,
    confidence,
    runs,
    attempts: attempts.length,
    passes,
    fails: attempts.length - passes,
    transitions,
    rerunFlips,
    trailingStreak,
    latestOutcome,
  };
}

/**
 * Build a reusable classifier with validated options. Throws a RangeError on
 * invalid options so misconfiguration surfaces before any history is read.
 */
export function buildInstabilityClassifier(
  options: CheckInstabilityOptions = {},
): InstabilityClassifier {
  const resolved = Object.freeze(resolveOptions(options));
  return {
    options: resolved,
    classify(history) {
      const groups = groupByCheck(history);
      return [...groups.keys()]
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((check) => classifyCheck(check, groups.get(check) as Attempt[], resolved));
    },
  };
}

/**
 * Classify every check in `history` as deterministic-pass, deterministic-fail,
 * flaky, or new, with a confidence label. Results are sorted by check name.
 */
export function classifyCheckInstability(
  history: readonly CheckRunRecord[],
  options: CheckInstabilityOptions = {},
): CheckInstabilityResult[] {
  return buildInstabilityClassifier(options).classify(history);
}
