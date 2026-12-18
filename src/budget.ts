// Deterministic CI time budget evaluation.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and treats the supplied durations and limits as read-only.
// The same input always produces the same output.

export interface CiTimeBudgetLimits {
  /** Budget for the sum of all suite durations. */
  totalMs: number;
  /** Per-suite budgets keyed by suite name. */
  perSuiteMs?: Readonly<Record<string, number>>;
  /** Budget applied to suites without an explicit per-suite entry. */
  defaultSuiteMs?: number;
  /** Maximum number of regressions to report; all are reported when omitted. */
  maxRegressions?: number;
}

export interface BudgetCheck {
  durationMs: number;
  /** `null` when no budget applies, in which case it is never over budget. */
  budgetMs: number | null;
  overBudget: boolean;
  /** Milliseconds above budget; 0 when within budget. */
  overByMs: number;
  /** Percent above budget, rounded to two decimals; 0 when within budget. */
  percentOverBudget: number;
}

export interface SuiteBudgetResult extends BudgetCheck {
  suite: string;
}

export interface BudgetEvaluation {
  /** Every suite, sorted by ascending code-unit order of the name. */
  suites: SuiteBudgetResult[];
  total: BudgetCheck;
  /** Over-budget suites, slowest regression (largest overByMs) first. */
  regressions: SuiteBudgetResult[];
  withinBudget: boolean;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareRegressions(
  a: SuiteBudgetResult,
  b: SuiteBudgetResult,
): number {
  return (
    b.overByMs - a.overByMs ||
    b.percentOverBudget - a.percentOverBudget ||
    compareCodeUnits(a.suite, b.suite)
  );
}

function roundPercent(value: number): number {
  return Math.round(value * 100) / 100;
}

function assertDuration(label: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(
      `${label} must be a finite, non-negative number of milliseconds`,
    );
  }
}

function assertBudget(label: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(
      `${label} must be a finite, positive number of milliseconds`,
    );
  }
}

function checkBudget(durationMs: number, budgetMs: number | null): BudgetCheck {
  if (budgetMs === null || durationMs <= budgetMs) {
    return {
      durationMs,
      budgetMs,
      overBudget: false,
      overByMs: 0,
      percentOverBudget: 0,
    };
  }
  const overByMs = durationMs - budgetMs;
  return {
    durationMs,
    budgetMs,
    overBudget: true,
    overByMs,
    percentOverBudget: roundPercent((overByMs / budgetMs) * 100),
  };
}

export function evaluateCiTimeBudget(
  suiteDurationsMs: Readonly<Record<string, number>>,
  limits: CiTimeBudgetLimits,
): BudgetEvaluation {
  assertBudget("limits.totalMs", limits.totalMs);
  if (limits.defaultSuiteMs !== undefined) {
    assertBudget("limits.defaultSuiteMs", limits.defaultSuiteMs);
  }
  const perSuiteMs = limits.perSuiteMs ?? {};
  for (const [suite, budgetMs] of Object.entries(perSuiteMs)) {
    assertBudget(`limits.perSuiteMs["${suite}"]`, budgetMs);
  }
  const maxRegressions = limits.maxRegressions;
  if (
    maxRegressions !== undefined &&
    (!Number.isInteger(maxRegressions) || maxRegressions < 0)
  ) {
    throw new RangeError("limits.maxRegressions must be a non-negative integer");
  }

  const suiteNames = Object.keys(suiteDurationsMs).sort(compareCodeUnits);
  let totalDurationMs = 0;
  const suites = suiteNames.map((suite): SuiteBudgetResult => {
    const durationMs = suiteDurationsMs[suite];
    assertDuration(`suiteDurationsMs["${suite}"]`, durationMs);
    totalDurationMs += durationMs;
    const budgetMs = Object.hasOwn(perSuiteMs, suite)
      ? perSuiteMs[suite]
      : (limits.defaultSuiteMs ?? null);
    return { suite, ...checkBudget(durationMs, budgetMs) };
  });

  const total = checkBudget(totalDurationMs, limits.totalMs);
  const overBudgetSuites = suites
    .filter((result) => result.overBudget)
    .sort(compareRegressions);
  const regressions =
    maxRegressions === undefined
      ? overBudgetSuites
      : overBudgetSuites.slice(0, maxRegressions);

  return {
    suites,
    total,
    regressions,
    withinBudget: !total.overBudget && overBudgetSuites.length === 0,
  };
}
