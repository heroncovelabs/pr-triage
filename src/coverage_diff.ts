// Deterministic line-coverage diffing between two LCOV reports.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and never mutates its inputs. Files are always reported in
// lexicographic path order and percentages are rounded to two decimals, so
// the same input always produces the same output.

export interface FileCoverage {
  file: string;
  linesFound: number;
  linesHit: number;
  /** linesHit / linesFound as a percentage; 100 when there are no lines. */
  pct: number;
}

export type FileDeltaStatus = "added" | "removed" | "changed" | "unchanged";

export interface FileCoverageDelta {
  file: string;
  status: FileDeltaStatus;
  /** null when the file is absent from the base report. */
  basePct: number | null;
  /** null when the file is absent from the head report. */
  headPct: number | null;
  /** headPct - basePct; null for added or removed files. */
  deltaPct: number | null;
}

export interface CoverageTotals {
  linesFound: number;
  linesHit: number;
  pct: number;
}

export interface CoverageDiffReport {
  /** Per-file deltas sorted by path, filtered by `minDeltaPct`. */
  files: FileCoverageDelta[];
  total: {
    base: CoverageTotals;
    head: CoverageTotals;
    deltaPct: number;
  };
}

export interface DiffCoverageOptions {
  /**
   * Omit changed/unchanged files whose absolute delta is below this many
   * percentage points. Added and removed files are always reported. Totals
   * always cover every file. Defaults to 0 (report every file).
   */
  minDeltaPct?: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Locale-independent ordinal comparison so path ordering is stable everywhere. */
function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function rawPct(linesFound: number, linesHit: number): number {
  return linesFound === 0 ? 100 : (linesHit / linesFound) * 100;
}

function parseCount(value: string, lineNo: number, tag: string): number {
  if (!/^\d+$/.test(value)) {
    throw new SyntaxError(`Invalid ${tag} value on line ${lineNo}: ${JSON.stringify(value)}`);
  }
  return Number(value);
}

interface RecordState {
  file: string;
  lf: number | null;
  lh: number | null;
  /** Hit counts per line number from DA entries, used when LF/LH are absent. */
  da: Map<number, number>;
}

/**
 * Parses LCOV text into per-file line-coverage summaries sorted by path.
 * LF/LH summaries are preferred; DA entries are used as a fallback. Repeated
 * records for the same file are combined by summing their counts.
 */
export function parseLcovSummary(lcovText: string): FileCoverage[] {
  const totals = new Map<string, { linesFound: number; linesHit: number }>();
  let current: RecordState | null = null;

  const flush = (): void => {
    if (current === null) return;
    const linesFound = current.lf ?? current.da.size;
    const linesHit = current.lh ?? [...current.da.values()].filter((hits) => hits > 0).length;
    if (linesHit > linesFound) {
      throw new RangeError(
        `Invalid coverage for ${current.file}: ${linesHit} lines hit exceeds ${linesFound} lines found`,
      );
    }
    const existing = totals.get(current.file) ?? { linesFound: 0, linesHit: 0 };
    totals.set(current.file, {
      linesFound: existing.linesFound + linesFound,
      linesHit: existing.linesHit + linesHit,
    });
    current = null;
  };

  const lines = lcovText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const lineNo = i + 1;
    if (line === "") continue;
    if (line === "end_of_record") {
      flush();
      continue;
    }

    const colon = line.indexOf(":");
    const tag = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).trim();

    if (tag === "SF") {
      flush();
      if (value === "") throw new SyntaxError(`Empty SF path on line ${lineNo}`);
      current = { file: value, lf: null, lh: null, da: new Map() };
      continue;
    }
    if (tag !== "LF" && tag !== "LH" && tag !== "DA") continue;
    if (current === null) {
      throw new SyntaxError(`${tag} entry outside of an SF record on line ${lineNo}`);
    }

    if (tag === "LF") current.lf = parseCount(value, lineNo, "LF");
    else if (tag === "LH") current.lh = parseCount(value, lineNo, "LH");
    else {
      const [lineField, hitsField] = value.split(",");
      const daLine = parseCount(lineField ?? "", lineNo, "DA line");
      const hits = parseCount(hitsField ?? "", lineNo, "DA hits");
      current.da.set(daLine, (current.da.get(daLine) ?? 0) + hits);
    }
  }
  flush();

  return [...totals.keys()]
    .sort(comparePaths)
    .map((file) => {
      const { linesFound, linesHit } = totals.get(file)!;
      return { file, linesFound, linesHit, pct: round2(rawPct(linesFound, linesHit)) };
    });
}

function sumTotals(files: readonly FileCoverage[]): { totals: CoverageTotals; raw: number } {
  let linesFound = 0;
  let linesHit = 0;
  for (const f of files) {
    linesFound += f.linesFound;
    linesHit += f.linesHit;
  }
  const raw = rawPct(linesFound, linesHit);
  return { totals: { linesFound, linesHit, pct: round2(raw) }, raw };
}

function indexByFile(files: readonly FileCoverage[], side: string): Map<string, FileCoverage> {
  const index = new Map<string, FileCoverage>();
  for (const f of files) {
    if (index.has(f.file)) throw new Error(`Duplicate file in ${side} coverage: ${f.file}`);
    index.set(f.file, f);
  }
  return index;
}

/**
 * Compares base and head coverage, producing per-file deltas (sorted by path)
 * and an overall line-coverage delta computed from summed line counts.
 */
export function diffCoverage(
  base: readonly FileCoverage[],
  head: readonly FileCoverage[],
  options: DiffCoverageOptions = {},
): CoverageDiffReport {
  const minDeltaPct = options.minDeltaPct ?? 0;
  if (!Number.isFinite(minDeltaPct) || minDeltaPct < 0) {
    throw new RangeError(`minDeltaPct must be a non-negative finite number, got ${minDeltaPct}`);
  }

  const baseIndex = indexByFile(base, "base");
  const headIndex = indexByFile(head, "head");
  const allFiles = [...new Set([...baseIndex.keys(), ...headIndex.keys()])].sort(comparePaths);

  const files: FileCoverageDelta[] = [];
  for (const file of allFiles) {
    const b = baseIndex.get(file);
    const h = headIndex.get(file);
    if (b === undefined && h !== undefined) {
      files.push({ file, status: "added", basePct: null, headPct: h.pct, deltaPct: null });
    } else if (b !== undefined && h === undefined) {
      files.push({ file, status: "removed", basePct: b.pct, headPct: null, deltaPct: null });
    } else if (b !== undefined && h !== undefined) {
      const deltaPct = round2(
        rawPct(h.linesFound, h.linesHit) - rawPct(b.linesFound, b.linesHit),
      );
      if (Math.abs(deltaPct) < minDeltaPct) continue;
      files.push({
        file,
        status: deltaPct === 0 ? "unchanged" : "changed",
        basePct: b.pct,
        headPct: h.pct,
        // Normalise -0 so results compare and serialise identically.
        deltaPct: deltaPct === 0 ? 0 : deltaPct,
      });
    }
  }

  const baseTotals = sumTotals(base);
  const headTotals = sumTotals(head);
  const totalDelta = round2(headTotals.raw - baseTotals.raw);

  return {
    files,
    total: {
      base: baseTotals.totals,
      head: headTotals.totals,
      deltaPct: totalDelta === 0 ? 0 : totalDelta,
    },
  };
}
