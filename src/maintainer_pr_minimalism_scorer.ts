// External-maintainer PR minimalism scoring against a diff budget.
//
// Zero runtime dependencies. A PR's diff stat is compared against a policy
// limiting changed files and changed lines (additions + deletions). Each
// breached budget costs a fixed penalty, and the score is clamped at 0, so the
// same stat and policy always produce the same score.

export interface PrDiffPolicy {
  /** Maximum number of changed files; a PR at exactly this count is within budget. */
  maxFiles: number;
  /** Maximum changed lines (additions + deletions); a PR at exactly this count is within budget. */
  maxLines: number;
}

export interface PrDiffStat {
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
}

export interface MinimalismScore {
  totalLines: number;
  filesWithinBudget: boolean;
  linesWithinBudget: boolean;
  /** 100 minus 25 per breached budget, clamped at 0. */
  score: number;
}

export const MAX_SCORE = 100;
export const BREACH_PENALTY = 25;

function assertCount(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${field}: expected a non-negative integer, got ${value}`);
  }
}

/** Scores how minimal a PR's diff is relative to the maintainer's diff budget. */
export function scoreMinimalism(stat: PrDiffStat, policy: PrDiffPolicy): MinimalismScore {
  assertCount(stat.filesChanged, "filesChanged");
  assertCount(stat.linesAdded, "linesAdded");
  assertCount(stat.linesRemoved, "linesRemoved");
  assertCount(policy.maxFiles, "maxFiles");
  assertCount(policy.maxLines, "maxLines");

  const totalLines = stat.linesAdded + stat.linesRemoved;
  const filesWithinBudget = stat.filesChanged <= policy.maxFiles;
  const linesWithinBudget = totalLines <= policy.maxLines;
  const breaches = [filesWithinBudget, linesWithinBudget].filter((within) => !within).length;

  return {
    totalLines,
    filesWithinBudget,
    linesWithinBudget,
    score: Math.max(0, MAX_SCORE - BREACH_PENALTY * breaches),
  };
}
