// Deterministic flakiness scoring for a single test's run history.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and treats the supplied outcomes as read-only. Outcomes are
// expected in chronological order (oldest first). The same input always
// produces the same output.

export type TestOutcome = "pass" | "fail";

export type FlakeClassification =
  | "stable_pass"
  | "stable_fail"
  | "flaky"
  | "insufficient_data";

export interface FlakeScore {
  runs: number;
  failures: number;
  /** Number of adjacent pass<->fail flips. */
  transitions: number;
  /** transitions / (runs - 1); 0 when fewer than two runs. */
  transitionRate: number;
  /** failures / runs; 0 when there are no runs. */
  failureRate: number;
  /** Longest run of consecutive failures anywhere in the history. */
  longestFailureStreak: number;
  /** Consecutive failures at the end (most recent part) of the history. */
  currentFailureStreak: number;
  classification: FlakeClassification;
}

/** Minimum number of runs required before a history is classified. */
export const MIN_RUNS_FOR_CLASSIFICATION = 3;

function classify(runs: number, failures: number): FlakeClassification {
  if (runs < MIN_RUNS_FOR_CLASSIFICATION) return "insufficient_data";
  if (failures === 0) return "stable_pass";
  if (failures === runs) return "stable_fail";
  return "flaky";
}

export function computeFlakeScore(outcomes: readonly TestOutcome[]): FlakeScore {
  const runs = outcomes.length;
  let failures = 0;
  let transitions = 0;
  let longestFailureStreak = 0;
  let currentFailureStreak = 0;

  for (let i = 0; i < runs; i += 1) {
    const outcome = outcomes[i];
    if (outcome !== "pass" && outcome !== "fail") {
      throw new TypeError(
        `Invalid outcome at index ${i}: expected "pass" or "fail", got ${JSON.stringify(outcome)}`,
      );
    }
    if (i > 0 && outcome !== outcomes[i - 1]) transitions += 1;

    if (outcome === "fail") {
      failures += 1;
      currentFailureStreak += 1;
      longestFailureStreak = Math.max(longestFailureStreak, currentFailureStreak);
    } else {
      currentFailureStreak = 0;
    }
  }

  return {
    runs,
    failures,
    transitions,
    transitionRate: runs < 2 ? 0 : transitions / (runs - 1),
    failureRate: runs === 0 ? 0 : failures / runs,
    longestFailureStreak,
    currentFailureStreak,
    classification: classify(runs, failures),
  };
}
