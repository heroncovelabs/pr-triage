// Per-pull-request size budget enforcement with warn and block thresholds.
//
// Zero runtime dependencies. Each PR's changed lines (additions + deletions)
// and changed file count are compared against optional warn and block limits.
// Verdicts are sorted by PR number and overages follow a fixed metric order,
// so the same pull requests and budget always produce the same output.

export interface PullRequestSize {
  number: number;
  additions: number;
  deletions: number;
  changedFiles: number;
}

export interface PrSizeBudget {
  /** Changed lines above which a PR is warned; omit for no warn limit. */
  warnChangedLines?: number;
  /** Changed lines above which a PR is blocked; omit for no block limit. */
  maxChangedLines?: number;
  /** Changed files above which a PR is warned; omit for no warn limit. */
  warnChangedFiles?: number;
  /** Changed files above which a PR is blocked; omit for no block limit. */
  maxChangedFiles?: number;
}

export type PrSizeMetric = "changed_lines" | "changed_files";
export type PrSizeVerdictLevel = "pass" | "warn" | "block";

export interface PrSizeOverage {
  metric: PrSizeMetric;
  level: Exclude<PrSizeVerdictLevel, "pass">;
  actual: number;
  limit: number;
  overage: number;
}

export interface PrSizeBudgetVerdict {
  number: number;
  verdict: PrSizeVerdictLevel;
  changedLines: number;
  changedFiles: number;
  /** Overages in a fixed order: changed lines first, then changed files. */
  overages: PrSizeOverage[];
  summary: string;
}

interface MetricLimits {
  warn: number | null;
  block: number | null;
}

function normalizeLimit(value: number | undefined, field: string): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid budget ${field}: expected a non-negative integer, got ${value}`);
  }
  return value;
}

function metricLimits(warnValue: number | undefined, blockValue: number | undefined, metric: string): MetricLimits {
  const warn = normalizeLimit(warnValue, `warn${metric}`);
  const block = normalizeLimit(blockValue, `max${metric}`);
  if (warn !== null && block !== null && warn > block) {
    throw new Error(`Invalid budget: warn${metric} (${warn}) exceeds max${metric} (${block})`);
  }
  return { warn, block };
}

function assertCount(value: number, field: string, prNumber: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${field} for PR #${prNumber}: expected a non-negative integer, got ${value}`);
  }
}

function checkMetric(metric: PrSizeMetric, actual: number, limits: MetricLimits): PrSizeOverage | null {
  if (limits.block !== null && actual > limits.block) {
    return { metric, level: "block", actual, limit: limits.block, overage: actual - limits.block };
  }
  if (limits.warn !== null && actual > limits.warn) {
    return { metric, level: "warn", actual, limit: limits.warn, overage: actual - limits.warn };
  }
  return null;
}

function describeOverage(overage: PrSizeOverage): string {
  const unit = overage.metric === "changed_lines" ? "changed lines" : "changed files";
  return `${unit} ${overage.actual} exceeds ${overage.level} limit ${overage.limit} by ${overage.overage}`;
}

/** Checks each PR against the size budget and returns verdicts sorted by PR number. */
export function enforcePrSizeBudget(
  pullRequests: readonly PullRequestSize[],
  budget: PrSizeBudget,
): PrSizeBudgetVerdict[] {
  const lineLimits = metricLimits(budget.warnChangedLines, budget.maxChangedLines, "ChangedLines");
  const fileLimits = metricLimits(budget.warnChangedFiles, budget.maxChangedFiles, "ChangedFiles");

  const seen = new Set<number>();
  for (const pr of pullRequests) {
    if (!Number.isInteger(pr.number) || pr.number <= 0) {
      throw new Error(`Invalid PR number: expected a positive integer, got ${pr.number}`);
    }
    if (seen.has(pr.number)) throw new Error(`Duplicate PR number: #${pr.number}`);
    seen.add(pr.number);
    assertCount(pr.additions, "additions", pr.number);
    assertCount(pr.deletions, "deletions", pr.number);
    assertCount(pr.changedFiles, "changedFiles", pr.number);
  }

  return [...pullRequests]
    .sort((a, b) => a.number - b.number)
    .map((pr) => {
      const changedLines = pr.additions + pr.deletions;
      const overages = [
        checkMetric("changed_lines", changedLines, lineLimits),
        checkMetric("changed_files", pr.changedFiles, fileLimits),
      ].filter((overage): overage is PrSizeOverage => overage !== null);

      const verdict: PrSizeVerdictLevel = overages.some((o) => o.level === "block")
        ? "block"
        : overages.length > 0
          ? "warn"
          : "pass";
      const summary =
        verdict === "pass"
          ? `PR #${pr.number} within budget: ${changedLines} changed lines in ${pr.changedFiles} files`
          : `PR #${pr.number} ${verdict}: ${overages.map(describeOverage).join("; ")}`;

      return { number: pr.number, verdict, changedLines, changedFiles: pr.changedFiles, overages, summary };
    });
}
