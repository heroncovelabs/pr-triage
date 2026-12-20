// Per-pull-request diff size budget enforcement.
//
// Zero runtime dependencies. A PR's per-file diffs are validated, normalised
// and merged by path, then compared against a budget of changed lines and
// changed files. Files are sorted ordinally and violations follow a fixed
// metric order, so the same diffs and budget always produce the same verdict.

export interface FileDiff {
  path: string;
  additions: number;
  deletions: number;
}

export interface DiffSizeBudget {
  /** Maximum changed lines (additions + deletions) across the PR; omit for no limit. */
  maxChangedLines?: number;
  /** Maximum number of distinct changed files; omit for no limit. */
  maxChangedFiles?: number;
}

export type BudgetMetric = "changed_lines" | "changed_files";
export type BudgetVerdict = "pass" | "over_budget";

export interface BudgetViolation {
  metric: BudgetMetric;
  actual: number;
  limit: number;
  excess: number;
}

export interface DiffSizeBudgetResult {
  verdict: BudgetVerdict;
  totals: { changedFiles: number; additions: number; deletions: number; changedLines: number };
  budget: { maxChangedLines: number | null; maxChangedFiles: number | null };
  /** Violations in a fixed order: changed lines first, then changed files. */
  violations: BudgetViolation[];
  /** Merged per-file diffs, sorted ordinally by path. */
  files: FileDiff[];
  summary: string;
}

export interface DiffSizeBudgetEnforcerInput {
  diffs: readonly FileDiff[];
  budget: DiffSizeBudget;
}

export interface DiffSizeBudgetEnforcerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: DiffSizeBudgetEnforcerInput): DiffSizeBudgetResult;
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function assertCount(value: number, field: string, path: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${field} count for ${path}: expected a non-negative integer, got ${value}`);
  }
}

function normalizeLimit(value: number | undefined, field: string): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid budget ${field}: expected a non-negative integer, got ${value}`);
  }
  return value;
}

/** Validates, normalises and merges duplicate paths, sorted ordinally by path. */
function normalizeDiffs(diffs: readonly FileDiff[]): FileDiff[] {
  const merged = new Map<string, FileDiff>();
  for (const diff of diffs) {
    const path = normalizePath(diff.path);
    if (path.length === 0) throw new Error("Invalid file diff: path is empty");
    assertCount(diff.additions, "additions", path);
    assertCount(diff.deletions, "deletions", path);
    const existing = merged.get(path);
    if (existing) {
      existing.additions += diff.additions;
      existing.deletions += diff.deletions;
    } else {
      merged.set(path, { path, additions: diff.additions, deletions: diff.deletions });
    }
  }
  return [...merged.values()].sort((a, b) => comparePaths(a.path, b.path));
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function checkLimit(metric: BudgetMetric, actual: number, limit: number | null): BudgetViolation | null {
  if (limit === null || actual <= limit) return null;
  return { metric, actual, limit, excess: actual - limit };
}

function describeViolation(violation: BudgetViolation): string {
  const unit = violation.metric === "changed_lines" ? "changed line" : "changed file";
  return `${plural(violation.actual, unit)} exceeds budget of ${violation.limit} by ${violation.excess}`;
}

/** Compares a PR's diffs against its size budget and returns a deterministic verdict. */
export function enforceDiffSizeBudget(diffs: readonly FileDiff[], budget: DiffSizeBudget): DiffSizeBudgetResult {
  const maxChangedLines = normalizeLimit(budget.maxChangedLines, "maxChangedLines");
  const maxChangedFiles = normalizeLimit(budget.maxChangedFiles, "maxChangedFiles");
  const files = normalizeDiffs(diffs);

  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const changedLines = additions + deletions;

  const violations = [
    checkLimit("changed_lines", changedLines, maxChangedLines),
    checkLimit("changed_files", files.length, maxChangedFiles),
  ].filter((violation): violation is BudgetViolation => violation !== null);

  const verdict: BudgetVerdict = violations.length === 0 ? "pass" : "over_budget";
  const summary =
    verdict === "pass"
      ? `Within budget: ${plural(changedLines, "changed line")} in ${plural(files.length, "file")}`
      : `Over budget: ${violations.map(describeViolation).join("; ")}`;

  return {
    verdict,
    totals: { changedFiles: files.length, additions, deletions, changedLines },
    budget: { maxChangedLines, maxChangedFiles },
    violations,
    files,
    summary,
  };
}

const NON_NEGATIVE_INTEGER = { type: "integer", minimum: 0 } as const;

/** Wraps `enforceDiffSizeBudget` as a named tool with a JSON Schema for its input. */
export function buildDiffSizeBudgetEnforcerTool(): DiffSizeBudgetEnforcerTool {
  return {
    name: "diff_size_budget_enforcer",
    description:
      "Checks a pull request's per-file diffs against a budget of changed lines and changed files " +
      "and returns a deterministic pass or over_budget verdict.",
    inputSchema: {
      type: "object",
      required: ["diffs", "budget"],
      additionalProperties: false,
      properties: {
        diffs: {
          type: "array",
          items: {
            type: "object",
            required: ["path", "additions", "deletions"],
            additionalProperties: false,
            properties: {
              path: { type: "string", minLength: 1 },
              additions: NON_NEGATIVE_INTEGER,
              deletions: NON_NEGATIVE_INTEGER,
            },
          },
        },
        budget: {
          type: "object",
          additionalProperties: false,
          properties: {
            maxChangedLines: NON_NEGATIVE_INTEGER,
            maxChangedFiles: NON_NEGATIVE_INTEGER,
          },
        },
      },
    },
    run: (input) => enforceDiffSizeBudget(input.diffs, input.budget),
  };
}
