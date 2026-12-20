// Deterministic bisection of a flaky test's outcome history across commits.
//
// History is ordered oldest to newest. Because the test is flaky, a single
// failure proves a commit is bad, but a pass only suggests it is good. The
// earliest commit with any failure is the first bad commit; the nearest earlier
// commit with enough clean passes is the last good commit. Everything after the
// last good commit up to and including the first bad commit is the suspect
// range. The module has zero runtime dependencies.

export type TestOutcome = "pass" | "fail" | "skip";

export interface CommitOutcomes {
  commit: string;
  // Outcomes of every run of the test at this commit; skips carry no signal.
  outcomes: readonly TestOutcome[];
}

export interface FlakyBisectOptions {
  // Clean passes (with no failures) required before a commit is trusted as good.
  minPasses?: number;
}

export type FlakyBisectStatus =
  // A trusted good commit precedes the first bad commit.
  | "isolated"
  // Failures exist but no earlier commit is trusted as good.
  | "no_good_baseline"
  // No run in the history failed.
  | "no_failures";

export interface FlakyBisectResult {
  status: FlakyBisectStatus;
  lastGoodCommit: string | null;
  firstBadCommit: string | null;
  // Commits after `lastGoodCommit` through `firstBadCommit`, oldest first.
  suspectRange: string[];
  // Failed runs divided by non-skipped runs from `firstBadCommit` onward.
  failureRate: number;
}

const VALID_OUTCOMES: ReadonlySet<string> = new Set(["pass", "fail", "skip"]);

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function count(outcomes: readonly TestOutcome[], outcome: TestOutcome): number {
  return outcomes.filter((value) => value === outcome).length;
}

function validate(history: readonly CommitOutcomes[], minPasses: number): void {
  if (!Number.isInteger(minPasses) || minPasses < 1) {
    throw new RangeError(`minPasses must be a positive integer, got ${minPasses}`);
  }
  const seen = new Set<string>();
  for (const entry of history) {
    if (entry.commit.trim() === "") {
      throw new TypeError("commit must be a non-empty string");
    }
    if (seen.has(entry.commit)) {
      throw new TypeError(`duplicate commit in history: ${entry.commit}`);
    }
    seen.add(entry.commit);
    for (const outcome of entry.outcomes) {
      if (!VALID_OUTCOMES.has(outcome)) {
        throw new TypeError(`invalid outcome for ${entry.commit}: ${String(outcome)}`);
      }
    }
  }
}

function failureRateFrom(history: readonly CommitOutcomes[], start: number): number {
  let failures = 0;
  let runs = 0;
  for (const entry of history.slice(start)) {
    failures += count(entry.outcomes, "fail");
    runs += entry.outcomes.length - count(entry.outcomes, "skip");
  }
  return runs === 0 ? 0 : round(failures / runs);
}

export function bisectFlakyTest(
  history: readonly CommitOutcomes[],
  options: FlakyBisectOptions = {},
): FlakyBisectResult {
  const minPasses = options.minPasses ?? 1;
  validate(history, minPasses);

  const firstBad = history.findIndex((entry) => entry.outcomes.includes("fail"));
  if (firstBad === -1) {
    return {
      status: "no_failures",
      lastGoodCommit: null,
      firstBadCommit: null,
      suspectRange: [],
      failureRate: 0,
    };
  }

  // Commits before `firstBad` have no failures, so only the pass count matters.
  let lastGood = firstBad - 1;
  while (lastGood >= 0 && count(history[lastGood].outcomes, "pass") < minPasses) {
    lastGood -= 1;
  }

  return {
    status: lastGood === -1 ? "no_good_baseline" : "isolated",
    lastGoodCommit: lastGood === -1 ? null : history[lastGood].commit,
    firstBadCommit: history[firstBad].commit,
    suspectRange: history.slice(lastGood + 1, firstBad + 1).map((entry) => entry.commit),
    failureRate: failureRateFrom(history, firstBad),
  };
}
