// Overlap and conflict-risk score for two diff hunk ranges.
//
// Zero runtime dependencies. A hunk covers `lineCount` lines starting at
// `start`, using the same numbering as a unified diff `@@ -start,count @@`
// header; a zero-length hunk is a pure insertion point that covers no lines.
// Scores are integer arithmetic over line counts, so the same inputs always
// produce the same result regardless of argument order.

export interface DiffHunkRange {
  path: string;
  /** First line of the hunk (1-based; 0 is allowed for hunks on an empty file). */
  start: number;
  /** Number of lines covered; 0 for a pure insertion point. */
  lineCount: number;
}

export type ConflictRiskLevel = "none" | "low" | "medium" | "high";

export interface HunkOverlapScore {
  sameFile: boolean;
  /** Number of lines covered by both hunks. */
  intersectionLength: number;
  /** Intersection over union of the covered lines (4 decimals); 0 when neither hunk covers a line. */
  overlapRatio: number;
  /** Untouched lines between the hunks; 0 when they touch or overlap, null for different files. */
  gap: number | null;
  /** Conflict risk from 0 (independent) to 100 (one hunk fully inside the other). */
  riskScore: number;
  riskLevel: ConflictRiskLevel;
}

/** Hunks this many untouched lines apart or closer can still conflict in a three-way merge. */
export const PROXIMITY_WINDOW = 3;

const OVERLAP_BASE_POINTS = 50;
const ADJACENT_POINTS = 40;
const POINTS_PER_GAP_LINE = 10;

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function assertRange(range: DiffHunkRange, label: string): void {
  if (normalizePath(range.path).length === 0) throw new Error(`Invalid hunk ${label}: path is empty`);
  if (!Number.isInteger(range.start) || range.start < 0) {
    throw new Error(`Invalid hunk ${label}: start must be a non-negative integer, got ${range.start}`);
  }
  if (!Number.isInteger(range.lineCount) || range.lineCount < 0) {
    throw new Error(`Invalid hunk ${label}: lineCount must be a non-negative integer, got ${range.lineCount}`);
  }
}

function levelFor(score: number): ConflictRiskLevel {
  if (score >= 75) return "high";
  if (score >= 50) return "medium";
  if (score > 0) return "low";
  return "none";
}

/**
 * Scores how much two hunks overlap and how likely they are to conflict.
 *
 * Overlapping hunks score 50 plus up to 50 more by how much of the smaller hunk
 * is shared. Hunks that touch score 40, losing 10 per untouched line between
 * them up to `PROXIMITY_WINDOW`. Hunks further apart or on different files score 0.
 */
export function scoreDiffHunkOverlap(a: DiffHunkRange, b: DiffHunkRange): HunkOverlapScore {
  assertRange(a, "a");
  assertRange(b, "b");

  if (normalizePath(a.path) !== normalizePath(b.path)) {
    return { sameFile: false, intersectionLength: 0, overlapRatio: 0, gap: null, riskScore: 0, riskLevel: "none" };
  }

  // Half-open line intervals [start, end).
  const endA = a.start + a.lineCount;
  const endB = b.start + b.lineCount;
  const innerStart = Math.max(a.start, b.start);
  const innerEnd = Math.min(endA, endB);
  const intersectionLength = Math.max(0, innerEnd - innerStart);
  const gap = Math.max(0, innerStart - innerEnd);
  const unionLength = a.lineCount + b.lineCount - intersectionLength;
  const overlapRatio = unionLength === 0 ? 0 : round4(intersectionLength / unionLength);

  let riskScore = 0;
  if (intersectionLength > 0) {
    const containment = intersectionLength / Math.min(a.lineCount, b.lineCount);
    riskScore = OVERLAP_BASE_POINTS + Math.round((100 - OVERLAP_BASE_POINTS) * containment);
  } else if (gap <= PROXIMITY_WINDOW) {
    riskScore = ADJACENT_POINTS - POINTS_PER_GAP_LINE * gap;
  }

  return { sameFile: true, intersectionLength, overlapRatio, gap, riskScore, riskLevel: levelFor(riskScore) };
}
