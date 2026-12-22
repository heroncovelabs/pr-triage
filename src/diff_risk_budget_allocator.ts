// Deterministic review/verification risk budget allocation for a pull request.
//
// Every changed file gets a risk score from three weights: how sensitive its
// path is (auth, payments, migrations, CI, ...), how large its diff is, and how
// much test coverage it lost or gained. A bounded budget is then shared across
// the files with max-min fairness ("water filling"): low-risk files are fully
// covered first and the remainder is split evenly among the riskier ones, never
// exceeding the optional per-file cap. Files whose risk exceeds their share are
// reported as over budget together with recommended mitigations. Zero runtime
// dependencies; inputs are treated as read-only and the same input always
// produces the same output.

export interface DiffFileChange {
  path: string;
  additions: number;
  deletions: number;
  /** Line-coverage change in percentage points (negative = coverage dropped). */
  coverageDelta?: number;
}

export interface DiffRiskBudget {
  /** Total risk the review and verification effort can absorb. */
  total: number;
  /** Maximum budget any single file may receive. Default unlimited. */
  perFileCap?: number;
}

export interface SensitivityRule {
  /** Matched against the file path; the first matching rule wins. */
  pattern: RegExp;
  weight: number;
  label: string;
}

export interface DiffRiskBudgetAllocatorOptions {
  /** Path sensitivity rules, checked in order. Default DEFAULT_SENSITIVITY_RULES. */
  sensitivityRules?: readonly SensitivityRule[];
  /** Sensitivity weight of paths matching no rule. Default 1. */
  defaultSensitivity?: number;
  /** Risk multiplier change per percentage point of coverage lost. Default 0.05. */
  coverageWeight?: number;
  /** Changed lines at or above which splitting the change is recommended. Default 400. */
  largeDiffLines?: number;
  /** Sensitivity at or above which owner review is recommended. Default 2. */
  ownerReviewSensitivity?: number;
}

export type RiskMitigation =
  | "require-owner-review"
  | "add-tests"
  | "split-change"
  | "add-reviewer";

export interface FileRiskAllocation {
  path: string;
  /** Label of the matching sensitivity rule, or "default". */
  sensitivityLabel: string;
  sensitivity: number;
  changedLines: number;
  sizeFactor: number;
  coverageFactor: number;
  risk: number;
  allocated: number;
  shortfall: number;
  overBudget: boolean;
  /** Recommended mitigations; empty when the file fits its allocation. */
  mitigations: RiskMitigation[];
}

export interface DiffRiskBudgetReport {
  budget: number;
  totalRisk: number;
  allocated: number;
  unallocated: number;
  withinBudget: boolean;
  /** All files, riskiest first (ties broken by path). */
  files: FileRiskAllocation[];
  /** Over-budget files, largest shortfall first (ties broken by path). */
  overBudget: FileRiskAllocation[];
}

export type DiffRiskBudgetAllocator = (
  diff: readonly DiffFileChange[],
  budget: number | DiffRiskBudget,
) => DiffRiskBudgetReport;

export const DEFAULT_SENSITIVITY_RULES: readonly SensitivityRule[] = [
  { pattern: /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i, weight: 0.5, label: "tests" },
  { pattern: /(^|\/)docs\/|\.mdx?$/i, weight: 0.25, label: "docs" },
  { pattern: /(^|\/)(auth|security|crypto|secrets?)([/._-]|$)/i, weight: 3, label: "security" },
  { pattern: /(^|\/)(payments?|billing)([/._-]|$)/i, weight: 3, label: "payments" },
  { pattern: /(^|\/)migrations?\/|\.sql$/i, weight: 2.5, label: "database" },
  {
    pattern: /(^|\/)(\.github\/workflows|infra|terraform|deploy)\/|(^|\/)Dockerfile$/i,
    weight: 2,
    label: "infrastructure",
  },
  {
    pattern: /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/i,
    weight: 1.5,
    label: "dependencies",
  },
];

const MIN_COVERAGE_FACTOR = 0.5;
const MAX_COVERAGE_FACTOR = 3;

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function requireNonNegative(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number, got ${value}`);
  }
  return value;
}

function requireLineCount(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
  return value;
}

function normalizeBudget(budget: number | DiffRiskBudget): Required<DiffRiskBudget> {
  const spec = typeof budget === "number" ? { total: budget } : budget;
  const total = requireNonNegative("budget.total", spec.total);
  const perFileCap = spec.perFileCap ?? Infinity;
  if (Number.isNaN(perFileCap) || perFileCap <= 0) {
    throw new RangeError(`budget.perFileCap must be positive, got ${perFileCap}`);
  }
  return { total, perFileCap };
}

/**
 * Split `total` across `demands` with max-min fairness: every demand is met
 * when possible, otherwise the largest demands share what is left equally.
 */
function waterFill(demands: readonly number[], total: number): number[] {
  const order = demands.map((_, index) => index).sort((a, b) => demands[a] - demands[b] || a - b);
  const allocations = new Array<number>(demands.length).fill(0);
  let remaining = total;
  order.forEach((index, position) => {
    const share = remaining / (order.length - position);
    const granted = Math.min(demands[index], share);
    allocations[index] = granted;
    remaining -= granted;
  });
  return allocations;
}

/** Build a risk budget allocator with custom weighting options. */
export function buildDiffRiskBudgetAllocator(
  options: DiffRiskBudgetAllocatorOptions = {},
): DiffRiskBudgetAllocator {
  const rules = options.sensitivityRules ?? DEFAULT_SENSITIVITY_RULES;
  const defaultSensitivity = requireNonNegative(
    "defaultSensitivity",
    options.defaultSensitivity ?? 1,
  );
  const coverageWeight = requireNonNegative("coverageWeight", options.coverageWeight ?? 0.05);
  const largeDiffLines = requireLineCount("largeDiffLines", options.largeDiffLines ?? 400);
  const ownerReviewSensitivity = requireNonNegative(
    "ownerReviewSensitivity",
    options.ownerReviewSensitivity ?? 2,
  );
  for (const rule of rules) requireNonNegative(`sensitivity weight for ${rule.label}`, rule.weight);

  const classify = (path: string): { label: string; weight: number } => {
    // String#search ignores lastIndex, so global/sticky patterns stay stateless.
    const rule = rules.find((candidate) => path.search(candidate.pattern) !== -1);
    return rule ? { label: rule.label, weight: rule.weight } : { label: "default", weight: defaultSensitivity };
  };

  const mitigate = (file: FileRiskAllocation, coverageDelta: number): RiskMitigation[] => {
    const mitigations: RiskMitigation[] = [];
    if (file.sensitivity >= ownerReviewSensitivity) mitigations.push("require-owner-review");
    if (coverageDelta < 0) mitigations.push("add-tests");
    if (file.changedLines >= largeDiffLines) mitigations.push("split-change");
    if (mitigations.length === 0) mitigations.push("add-reviewer");
    return mitigations;
  };

  return (diff, budget) => {
    const { total, perFileCap } = normalizeBudget(budget);
    const seen = new Set<string>();
    const scored = diff.map((change) => {
      if (change.path.length === 0) throw new RangeError("path must not be empty");
      if (seen.has(change.path)) throw new RangeError(`duplicate path in diff: ${change.path}`);
      seen.add(change.path);
      const additions = requireLineCount(`additions for ${change.path}`, change.additions);
      const deletions = requireLineCount(`deletions for ${change.path}`, change.deletions);
      const coverageDelta = change.coverageDelta ?? 0;
      if (!Number.isFinite(coverageDelta)) {
        throw new RangeError(`coverageDelta for ${change.path} must be finite, got ${coverageDelta}`);
      }

      const { label, weight } = classify(change.path);
      const changedLines = additions + deletions;
      // log2(2 + n): a touched file always carries some risk, growing sub-linearly.
      const sizeFactor = Math.log2(2 + changedLines);
      const coverageFactor = Math.min(
        MAX_COVERAGE_FACTOR,
        Math.max(MIN_COVERAGE_FACTOR, 1 - coverageDelta * coverageWeight),
      );
      return {
        path: change.path,
        label,
        weight,
        changedLines,
        sizeFactor,
        coverageFactor,
        coverageDelta,
        risk: weight * sizeFactor * coverageFactor,
      };
    });

    const allocations = waterFill(
      scored.map((file) => Math.min(file.risk, perFileCap)),
      total,
    );

    const files = scored.map((file, index): FileRiskAllocation => {
      const allocated = round(allocations[index]);
      const risk = round(file.risk);
      const shortfall = round(Math.max(0, risk - allocated));
      const allocation: FileRiskAllocation = {
        path: file.path,
        sensitivityLabel: file.label,
        sensitivity: file.weight,
        changedLines: file.changedLines,
        sizeFactor: round(file.sizeFactor),
        coverageFactor: round(file.coverageFactor),
        risk,
        allocated,
        shortfall,
        overBudget: shortfall > 0,
        mitigations: [],
      };
      if (allocation.overBudget) allocation.mitigations = mitigate(allocation, file.coverageDelta);
      return allocation;
    });

    const byPath = (a: FileRiskAllocation, b: FileRiskAllocation): number =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    files.sort((a, b) => b.risk - a.risk || byPath(a, b));
    const overBudget = files
      .filter((file) => file.overBudget)
      .sort((a, b) => b.shortfall - a.shortfall || byPath(a, b));

    const allocatedTotal = round(allocations.reduce((sum, value) => sum + value, 0));
    return {
      budget: total,
      totalRisk: round(scored.reduce((sum, file) => sum + file.risk, 0)),
      allocated: allocatedTotal,
      unallocated: round(Math.max(0, total - allocatedTotal)),
      withinBudget: overBudget.length === 0,
      files,
      overBudget,
    };
  };
}

const defaultAllocator = buildDiffRiskBudgetAllocator();

/** Allocate `budget` across `diff` using the default weighting options. */
export function allocateDiffRiskBudget(
  diff: readonly DiffFileChange[],
  budget: number | DiffRiskBudget,
): DiffRiskBudgetReport {
  return defaultAllocator(diff, budget);
}
