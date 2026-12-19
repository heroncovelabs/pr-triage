// Weekly engineering CI health digest rendered as Markdown and JSON.
//
// From the CI runs of one week this module derives three headline metrics:
// the tests that most often passed only after a retry (top flaky tests), how
// often a green branch turned red on its next run (regression rate), and how
// long red branches took to turn green again (mean time to green).
//
// Zero runtime dependencies: no I/O, inputs are never mutated, and the same
// input always renders the same output.

export type CiRunStatus = "passed" | "failed";

/** "flaky" means the test failed at first and passed on a retry. */
export type CiTestOutcome = "passed" | "failed" | "flaky";

export interface CiTestResult {
  name: string;
  outcome: CiTestOutcome;
}

export interface CiRun {
  id: string;
  branch: string;
  status: CiRunStatus;
  /** Run completion time in epoch milliseconds. */
  finishedAt: number;
  tests?: readonly CiTestResult[];
}

export interface FlakyTestStat {
  name: string;
  /** Runs in which the test passed only after a retry. */
  flakyRuns: number;
  /** Runs that reported the test at all. */
  totalRuns: number;
  /** flakyRuns / totalRuns. */
  flakeRate: number;
}

export interface WeeklyCiHealthDigest {
  /** Inclusive window start (ISO 8601); null when no window was given. */
  weekStart: string | null;
  /** Exclusive window end (ISO 8601); null when no window was given. */
  weekEnd: string | null;
  totalRuns: number;
  failedRuns: number;
  /** Most flaky tests first, at most `topN` entries. */
  topFlakyTests: FlakyTestStat[];
  /** Failed runs whose previous run on the same branch passed. */
  regressions: number;
  /** Runs whose previous run on the same branch passed. */
  runsAfterGreen: number;
  /** regressions / runsAfterGreen; 0 when no run followed a green one. */
  regressionRate: number;
  /** Red streaks that ended with a passing run. */
  recoveries: number;
  /** Red streaks still failing at the end of the window. */
  openRedStreaks: number;
  /** Mean ms from the first failed run of a streak to the next pass; null without recoveries. */
  meanTimeToGreenMs: number | null;
}

export interface WeeklyCiHealthOptions {
  /** Window start in epoch ms; when set, only runs finishing within 7 days of it count. */
  weekStart?: number;
  /** Maximum flaky tests listed. Defaults to 5. */
  topN?: number;
  /** Markdown heading text. Defaults to "Weekly CI health". */
  title?: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_TOP_N = 5;
const DEFAULT_TITLE = "Weekly CI health";
const RUN_STATUSES: ReadonlySet<string> = new Set<CiRunStatus>(["passed", "failed"]);
const TEST_OUTCOMES: ReadonlySet<string> = new Set<CiTestOutcome>(["passed", "failed", "flaky"]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateRuns(runs: readonly CiRun[]): void {
  const seenIds = new Set<string>();
  for (const run of runs) {
    if (typeof run.id !== "string" || run.id.length === 0) {
      throw new TypeError("run id must be a non-empty string");
    }
    const label = JSON.stringify(run.id);
    if (seenIds.has(run.id)) throw new Error(`Duplicate run ${label}`);
    seenIds.add(run.id);
    if (!RUN_STATUSES.has(run.status)) {
      throw new TypeError(`Invalid status for run ${label}: ${JSON.stringify(run.status)}`);
    }
    if (!Number.isFinite(run.finishedAt)) {
      throw new RangeError(`Invalid finishedAt for run ${label}: ${run.finishedAt}`);
    }
    for (const test of run.tests ?? []) {
      if (!TEST_OUTCOMES.has(test.outcome)) {
        throw new TypeError(
          `Invalid outcome for test ${JSON.stringify(test.name)} in run ${label}: ${JSON.stringify(test.outcome)}`,
        );
      }
    }
  }
}

/** Ranks tests by flaky runs, then flake rate, then name; tests that never flaked are omitted. */
export function rankFlakyTests(runs: readonly CiRun[], topN = DEFAULT_TOP_N): FlakyTestStat[] {
  const counts = new Map<string, { flakyRuns: number; totalRuns: number }>();
  for (const run of runs) {
    const outcomes = new Map<string, boolean>();
    for (const test of run.tests ?? []) {
      outcomes.set(test.name, (outcomes.get(test.name) ?? false) || test.outcome === "flaky");
    }
    for (const [name, flaky] of outcomes) {
      const entry = counts.get(name) ?? { flakyRuns: 0, totalRuns: 0 };
      entry.totalRuns += 1;
      if (flaky) entry.flakyRuns += 1;
      counts.set(name, entry);
    }
  }
  return [...counts]
    .filter(([, entry]) => entry.flakyRuns > 0)
    .map(([name, entry]) => ({ name, ...entry, flakeRate: entry.flakyRuns / entry.totalRuns }))
    .sort(
      (a, b) =>
        b.flakyRuns - a.flakyRuns || b.flakeRate - a.flakeRate || compareText(a.name, b.name),
    )
    .slice(0, Math.max(0, Math.floor(topN)));
}

/**
 * Builds the weekly digest. Runs are grouped by branch and ordered by
 * finishedAt (ties by id) to find green-to-red regressions and red streaks.
 * Invalid runs, outcomes and duplicate ids throw.
 */
export function buildWeeklyCiHealth(
  runs: readonly CiRun[],
  options: WeeklyCiHealthOptions = {},
): WeeklyCiHealthDigest {
  validateRuns(runs);
  const { weekStart } = options;
  if (weekStart !== undefined && !Number.isFinite(weekStart)) {
    throw new RangeError(`Invalid weekStart: ${weekStart}`);
  }
  const inWindow =
    weekStart === undefined
      ? [...runs]
      : runs.filter((run) => run.finishedAt >= weekStart && run.finishedAt < weekStart + WEEK_MS);

  const byBranch = new Map<string, CiRun[]>();
  for (const run of inWindow) {
    const branchRuns = byBranch.get(run.branch) ?? [];
    branchRuns.push(run);
    byBranch.set(run.branch, branchRuns);
  }

  let regressions = 0;
  let runsAfterGreen = 0;
  let openRedStreaks = 0;
  const timesToGreen: number[] = [];
  for (const branchRuns of byBranch.values()) {
    branchRuns.sort((a, b) => a.finishedAt - b.finishedAt || compareText(a.id, b.id));
    let previous: CiRun | null = null;
    let redSince: number | null = null;
    for (const run of branchRuns) {
      if (previous?.status === "passed") {
        runsAfterGreen += 1;
        if (run.status === "failed") regressions += 1;
      }
      if (run.status === "failed") {
        redSince ??= run.finishedAt;
      } else if (redSince !== null) {
        timesToGreen.push(run.finishedAt - redSince);
        redSince = null;
      }
      previous = run;
    }
    if (redSince !== null) openRedStreaks += 1;
  }

  return {
    weekStart: weekStart === undefined ? null : new Date(weekStart).toISOString(),
    weekEnd: weekStart === undefined ? null : new Date(weekStart + WEEK_MS).toISOString(),
    totalRuns: inWindow.length,
    failedRuns: inWindow.filter((run) => run.status === "failed").length,
    topFlakyTests: rankFlakyTests(inWindow, options.topN ?? DEFAULT_TOP_N),
    regressions,
    runsAfterGreen,
    regressionRate: runsAfterGreen === 0 ? 0 : regressions / runsAfterGreen,
    recoveries: timesToGreen.length,
    openRedStreaks,
    meanTimeToGreenMs:
      timesToGreen.length === 0
        ? null
        : timesToGreen.reduce((sum, ms) => sum + ms, 0) / timesToGreen.length,
  };
}

/** Formats a duration as its two most significant units, e.g. "1h 5m" or "42s". */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const parts: [number, string][] = [
    [Math.floor(totalSeconds / 86400), "d"],
    [Math.floor((totalSeconds % 86400) / 3600), "h"],
    [Math.floor((totalSeconds % 3600) / 60), "m"],
    [totalSeconds % 60, "s"],
  ];
  const first = parts.findIndex(([value]) => value > 0);
  if (first === -1) return "0s";
  return parts
    .slice(first, first + 2)
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join(" ");
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Escapes inline markdown so arbitrary text renders literally on one line. */
function escapeInline(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_{}[\]()#+!<>|~]/g, "\\$&");
}

/** Renders the digest as markdown ending in a newline. */
export function renderWeeklyCiHealthMarkdown(
  runs: readonly CiRun[],
  options: WeeklyCiHealthOptions = {},
): string {
  const digest = buildWeeklyCiHealth(runs, options);
  const title = escapeInline(options.title ?? DEFAULT_TITLE);
  const lines = [`## ${title}`, ""];
  if (digest.weekStart !== null && digest.weekEnd !== null) {
    lines.push(`Window: ${digest.weekStart.slice(0, 10)} to ${digest.weekEnd.slice(0, 10)} (exclusive)`, "");
  }
  if (digest.totalRuns === 0) {
    lines.push("No CI runs recorded.");
    return `${lines.join("\n")}\n`;
  }

  const meanTimeToGreen =
    digest.meanTimeToGreenMs === null ? "n/a" : formatDuration(digest.meanTimeToGreenMs);
  lines.push(
    `- Runs: ${digest.totalRuns} (${digest.failedRuns} failed)`,
    `- Regression rate: ${formatPercent(digest.regressionRate)} (${digest.regressions} of ${digest.runsAfterGreen} runs after green)`,
    `- Mean time to green: ${meanTimeToGreen} (${digest.recoveries} recovered, ${digest.openRedStreaks} still red)`,
    "",
    "### Top flaky tests",
    "",
  );
  if (digest.topFlakyTests.length === 0) {
    lines.push("No flaky tests detected.");
  } else {
    lines.push("| # | Test | Flaky runs | Flake rate |", "| --- | --- | --- | --- |");
    digest.topFlakyTests.forEach((test, index) => {
      lines.push(
        `| ${index + 1} | ${escapeInline(test.name)} | ${test.flakyRuns}/${test.totalRuns} | ${formatPercent(test.flakeRate)} |`,
      );
    });
  }
  return `${lines.join("\n")}\n`;
}

/** Renders the digest as pretty-printed JSON ending in a newline. */
export function renderWeeklyCiHealthJson(
  runs: readonly CiRun[],
  options: WeeklyCiHealthOptions = {},
): string {
  return `${JSON.stringify(buildWeeklyCiHealth(runs, options), null, 2)}\n`;
}
