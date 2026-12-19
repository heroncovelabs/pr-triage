// Coverage delta gate: compares baseline vs head line/branch coverage
// summaries per file and decides whether a change may merge.
//
// Two rules are enforced:
//   1. Patch coverage: every changed file in head must reach
//      `minPatchCoveragePct` for lines and (when it has branches) branches.
//   2. Total drop: overall line and branch coverage may not fall by more than
//      `maxTotalDropPct` percentage points relative to the baseline.
//
// The module has zero runtime dependencies, never mutates its inputs, and is
// fully deterministic: percentages are rounded to two decimals and offending
// files are sorted by shortfall (largest first), then by path.

export interface CoverageCounts {
  total: number;
  covered: number;
}

export interface FileCoverageSummary {
  file: string;
  lines: CoverageCounts;
  /** Omitted when the coverage tool does not report branches. */
  branches?: CoverageCounts;
}

export interface CoverageGateOptions {
  /** Minimum line/branch percentage each changed file must reach. Defaults to 80. */
  minPatchCoveragePct?: number;
  /** Maximum allowed drop in total line/branch percentage points. Defaults to 0. */
  maxTotalDropPct?: number;
  /**
   * Files touched by the patch. Defaults to head files that are new or whose
   * coverage counts differ from the baseline. Paths absent from head are ignored.
   */
  changedFiles?: readonly string[];
}

export type CoverageMetric = "lines" | "branches";

export interface MetricDelta {
  /** Percentages are null for a side with no countable items; deltaPct then is null too. */
  basePct: number | null;
  headPct: number | null;
  deltaPct: number | null;
}

export interface PatchFileResult {
  file: string;
  linePct: number;
  /** null when the file has no branches in head. */
  branchPct: number | null;
}

export interface OffendingFile extends PatchFileResult {
  /** Metrics that fell below the minimum. */
  failedMetrics: CoverageMetric[];
  /** Largest gap, in percentage points, between the minimum and a failed metric. */
  shortfallPct: number;
}

export interface CoverageGateVerdict {
  passed: boolean;
  minPatchCoveragePct: number;
  maxTotalDropPct: number;
  totals: Record<CoverageMetric, MetricDelta>;
  /** Changed files evaluated for patch coverage, sorted by path. */
  patchFiles: PatchFileResult[];
  /** Changed files below the minimum, sorted by shortfall desc, then path. */
  offenders: OffendingFile[];
  /** Human-readable reasons for failure; empty when the gate passes. */
  failures: string[];
}

const METRICS: readonly CoverageMetric[] = ["lines", "branches"];

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Normalise -0 so results compare and serialise identically.
  return rounded === 0 ? 0 : rounded;
}

/** Locale-independent ordinal comparison so path ordering is stable everywhere. */
function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pct(counts: CoverageCounts): number {
  return counts.total === 0 ? 100 : (counts.covered / counts.total) * 100;
}

function validateCounts(counts: CoverageCounts, label: string): void {
  const { total, covered } = counts;
  if (!Number.isInteger(total) || !Number.isInteger(covered) || total < 0 || covered < 0) {
    throw new RangeError(`${label} counts must be non-negative integers`);
  }
  if (covered > total) {
    throw new RangeError(`${label} covered (${covered}) exceeds total (${total})`);
  }
}

function indexByFile(
  files: readonly FileCoverageSummary[],
  side: string,
): Map<string, FileCoverageSummary> {
  const index = new Map<string, FileCoverageSummary>();
  for (const f of files) {
    if (f.file === "") throw new Error(`Empty file path in ${side} coverage`);
    if (index.has(f.file)) throw new Error(`Duplicate file in ${side} coverage: ${f.file}`);
    validateCounts(f.lines, `${side} ${f.file} lines`);
    if (f.branches !== undefined) validateCounts(f.branches, `${side} ${f.file} branches`);
    index.set(f.file, f);
  }
  return index;
}

function sumMetric(files: readonly FileCoverageSummary[], metric: CoverageMetric): CoverageCounts {
  let total = 0;
  let covered = 0;
  for (const f of files) {
    const counts = f[metric];
    if (counts === undefined) continue;
    total += counts.total;
    covered += counts.covered;
  }
  return { total, covered };
}

function totalDelta(
  base: readonly FileCoverageSummary[],
  head: readonly FileCoverageSummary[],
  metric: CoverageMetric,
): MetricDelta {
  const b = sumMetric(base, metric);
  const h = sumMetric(head, metric);
  // A side with nothing to count (e.g. no baseline yet) has no meaningful percentage.
  const basePct = b.total === 0 ? null : pct(b);
  const headPct = h.total === 0 ? null : pct(h);
  return {
    basePct: basePct === null ? null : round2(basePct),
    headPct: headPct === null ? null : round2(headPct),
    deltaPct: basePct === null || headPct === null ? null : round2(headPct - basePct),
  };
}

function sameCounts(a: CoverageCounts | undefined, b: CoverageCounts | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.total === b.total && a.covered === b.covered;
}

function isChanged(base: FileCoverageSummary | undefined, head: FileCoverageSummary): boolean {
  return (
    base === undefined ||
    !sameCounts(base.lines, head.lines) ||
    !sameCounts(base.branches, head.branches)
  );
}

function checkPct(value: number, name: string, max: number): void {
  if (!Number.isFinite(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be a finite number between 0 and ${max}, got ${value}`);
  }
}

/**
 * Evaluates the coverage gate for a baseline/head pair of per-file summaries.
 * Throws on malformed input (duplicate paths, invalid counts or thresholds).
 */
export function evaluateCoverageGate(
  base: readonly FileCoverageSummary[],
  head: readonly FileCoverageSummary[],
  options: CoverageGateOptions = {},
): CoverageGateVerdict {
  const minPatchCoveragePct = options.minPatchCoveragePct ?? 80;
  const maxTotalDropPct = options.maxTotalDropPct ?? 0;
  checkPct(minPatchCoveragePct, "minPatchCoveragePct", 100);
  checkPct(maxTotalDropPct, "maxTotalDropPct", 100);

  const baseIndex = indexByFile(base, "base");
  const headIndex = indexByFile(head, "head");

  const changed =
    options.changedFiles !== undefined
      ? [...new Set(options.changedFiles)].filter((file) => headIndex.has(file))
      : [...headIndex.keys()].filter((file) => isChanged(baseIndex.get(file), headIndex.get(file)!));

  const patchFiles: PatchFileResult[] = [];
  const offenders: OffendingFile[] = [];
  for (const file of changed.sort(comparePaths)) {
    const h = headIndex.get(file)!;
    const linePct = round2(pct(h.lines));
    const branchPct =
      h.branches === undefined || h.branches.total === 0 ? null : round2(pct(h.branches));
    patchFiles.push({ file, linePct, branchPct });

    const failedMetrics: CoverageMetric[] = [];
    let shortfallPct = 0;
    for (const [metric, value] of [["lines", linePct], ["branches", branchPct]] as const) {
      if (value === null || value >= minPatchCoveragePct) continue;
      failedMetrics.push(metric);
      shortfallPct = Math.max(shortfallPct, round2(minPatchCoveragePct - value));
    }
    if (failedMetrics.length > 0) {
      offenders.push({ file, linePct, branchPct, failedMetrics, shortfallPct });
    }
  }
  offenders.sort((a, b) => b.shortfallPct - a.shortfallPct || comparePaths(a.file, b.file));

  const totals = {
    lines: totalDelta(base, head, "lines"),
    branches: totalDelta(base, head, "branches"),
  };

  const failures: string[] = [];
  for (const metric of METRICS) {
    const { deltaPct } = totals[metric];
    if (deltaPct !== null && -deltaPct > maxTotalDropPct) {
      failures.push(
        `Total ${metric} coverage dropped by ${-deltaPct} pts (max allowed ${maxTotalDropPct})`,
      );
    }
  }
  for (const o of offenders) {
    failures.push(
      `${o.file} is ${o.shortfallPct} pts below the ${minPatchCoveragePct}% patch minimum (${o.failedMetrics.join(", ")})`,
    );
  }

  return {
    passed: failures.length === 0,
    minPatchCoveragePct,
    maxTotalDropPct,
    totals,
    patchFiles,
    offenders,
    failures,
  };
}

function fmtPct(value: number | null): string {
  return value === null ? "n/a" : `${value.toFixed(2)}%`;
}

function fmtDelta(value: number | null): string {
  if (value === null) return "n/a";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}`;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** Renders a verdict as a deterministic Markdown summary suitable for a PR comment. */
export function formatCoverageGateMd(verdict: CoverageGateVerdict): string {
  const lines: string[] = [
    `## Coverage gate: ${verdict.passed ? "PASSED" : "FAILED"}`,
    "",
    `Minimum patch coverage: ${verdict.minPatchCoveragePct}% · Max total drop: ${verdict.maxTotalDropPct} pts`,
    "",
    "| Metric | Base | Head | Delta |",
    "| --- | --- | --- | --- |",
  ];
  for (const metric of METRICS) {
    const t = verdict.totals[metric];
    lines.push(`| ${metric} | ${fmtPct(t.basePct)} | ${fmtPct(t.headPct)} | ${fmtDelta(t.deltaPct)} |`);
  }

  if (verdict.offenders.length > 0) {
    lines.push(
      "",
      "### Files below patch minimum",
      "",
      "| File | Lines | Branches | Shortfall |",
      "| --- | --- | --- | --- |",
    );
    for (const o of verdict.offenders) {
      lines.push(
        `| ${escapeCell(o.file)} | ${fmtPct(o.linePct)} | ${fmtPct(o.branchPct)} | ${o.shortfallPct.toFixed(2)} pts |`,
      );
    }
  }

  if (verdict.failures.length > 0) {
    lines.push("", "### Failures", "", ...verdict.failures.map((f) => `- ${f}`));
  }

  return `${lines.join("\n")}\n`;
}
