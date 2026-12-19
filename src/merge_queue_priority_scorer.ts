// Deterministic priority scorer for queued merge candidates.
//
// Zero runtime dependencies. Every candidate is scored from four factors and
// the queue is returned ordered by descending priority:
//
// - age: how long the candidate has been waiting (longer waits score higher);
// - change size: how much the candidate touches (smaller changes score higher,
//   because they review and land faster);
// - critical paths: whether it touches critical paths such as CI configuration,
//   lockfiles, migrations or auth code (touching them raises priority);
// - CI status: the weight of the greenest CI run (passing CI scores highest).
//
// The score is a sum of integer points clamped to 0-100. Ties are broken by the
// smallest candidate id (ordinal comparison) so the same set of candidates
// always produces the same queue, regardless of input order. Inputs are never
// mutated.

import { isMigrationPath, isAuthPath } from "./pr_risk_explainer.js";
import { isCiWorkflowPath, isLockfilePath } from "./pr_size_risk_scorer.js";
import { isTestPath } from "./diff_stats.js";

export type MergeQueueCiStatus = "passed" | "pending" | "running" | "failed" | "cancelled" | "skipped";

export interface MergeQueueCandidate {
  /** Unique identifier of the candidate (for example a pull request id). */
  id: string;
  /** Repository-relative paths the candidate changes. */
  files: readonly string[];
  /**
   * How long the candidate has been waiting in the queue.
   * Give either `ageMinutes` (a whole number of minutes) or `enqueuedAt`
   * (an epoch timestamp or date string, read against `now`), or both; when both
   * are present the larger wait wins. A missing age, a negative age, or a
   * timestamp in the future counts as no wait.
   */
  ageMinutes?: number;
  enqueuedAt?: Date | number | string;
  /** Reference time for `enqueuedAt`; defaults to the current clock. */
  now?: Date | number | string;
  /** Lines added by the change; defaults to 0. */
  linesAdded?: number;
  /** Lines deleted by the change; defaults to 0. */
  linesDeleted?: number;
  /**
   * CI status of the candidate; defaults to `"pending"`. A list of per-check
   * statuses is folded to the single status with the highest weight.
   */
  ciStatus?: MergeQueueCiStatus | readonly MergeQueueCiStatus[];
}

export interface MergeQueueScoreBreakdown {
  age: number;
  /** Larger changes earn smaller (or zero) points. */
  size: number;
  /** Points for touching critical paths. */
  criticalPaths: number;
  ciStatus: number;
}

export interface ScoredMergeQueueCandidate {
  id: string;
  /** Final score in 0-100; higher goes first. */
  score: number;
  /** Zero-based position in the returned priority queue. */
  rank: number;
  /** Points earned by each factor, in a fixed order. */
  breakdown: MergeQueueScoreBreakdown;
  /** Normalised, de-duplicated and ordinally sorted paths the candidate touches. */
  files: string[];
  /** Critical paths the candidate touches, sorted. */
  criticalFiles: string[];
  /** Whether the candidate touches at least one critical path. */
  touchesCriticalPath: boolean;
  /** Normalised waiting time in whole minutes. */
  ageMinutes: number;
  /** Lines added plus lines deleted. */
  changedLines: number;
  ciStatus: MergeQueueCiStatus;
}

export interface MergeQueueScoreOptions {
  /**
   * Extra repository-relative path prefixes that are critical paths (or, with
   * `criticalPathsMode: "replace"`, the complete critical path list). A
   * directory prefix such as `"infra"` matches every path below it.
   */
  criticalPaths?: readonly string[];
  /** `"extend"` (default) adds `criticalPaths` to the built-in list; `"replace"` uses only `criticalPaths`. */
  criticalPathsMode?: "extend" | "replace";
  /** Waiting time in minutes that earns the full age points. Defaults to 1440 (24 hours). */
  maxAgeMinutes?: number;
  /** Changed lines at or below which no size points are deducted. Defaults to 50. */
  freeChangedLines?: number;
  /** Overrides the points per CI status. */
  ciWeights?: Partial<Record<MergeQueueCiStatus, number>>;
  /** Reference time for `enqueuedAt` when a candidate has no own `now`. */
  now?: Date | number | string;
}

/** Waiting time in minutes that earns the full age points. */
export const DEFAULT_MAX_AGE_MINUTES = 1440;
/** Age points are linear in waiting time up to `maxAgeMinutes`. */
export const AGE_POINTS_MAX = 30;
/** Changed lines at or below this count earn no size deduction. */
export const DEFAULT_FREE_CHANGED_LINES = 50;
/** Size points are linear from the free allowance down to zero at this many lines. */
export const SIZE_LINE_CAP = 1500;
export const SIZE_POINTS_MAX = 20;
/** Points for touching at least one critical path. */
export const CRITICAL_PATH_POINTS = 20;
/** Highest possible score. */
export const MAX_PRIORITY_SCORE = 100;

/** Points per CI status. */
export const CI_STATUS_WEIGHTS: Readonly<Record<MergeQueueCiStatus, number>> = {
  passed: 25,
  pending: 10,
  running: 10,
  failed: 0,
  cancelled: 0,
  skipped: 0,
};

/** CI statuses in precedence order: the strongest status wins when several are given. */
const CI_STATUSES: readonly MergeQueueCiStatus[] = ["passed", "pending", "running", "failed", "cancelled", "skipped"];
const CI_STATUS_SET = new Set<string>(CI_STATUSES);

/** Precedence used to fold equally weighted statuses: a failure outranks a cancellation, which outranks a skip. */
function statusRank(status: MergeQueueCiStatus): number {
  return CI_STATUSES.indexOf(status);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function normalizeCriticalPaths(paths: readonly string[] | undefined): string[] {
  const out = new Set<string>();
  for (const raw of paths ?? []) {
    const path = normalizePath(raw).replace(/\/+$/, "");
    if (path.length > 0) out.add(path);
  }
  return [...out];
}

/** True when `path` is the critical path itself or sits inside it as a directory prefix. */
function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Built-in critical paths: CI configuration, dependency lockfiles, database
 * migrations and auth code. Test files never count as critical paths.
 */
export function isCriticalPath(path: string): boolean {
  const normalized = normalizePath(path);
  if (normalized.length === 0 || isTestPath(normalized)) return false;
  return (
    isCiWorkflowPath(normalized) ||
    isLockfilePath(normalized) ||
    isMigrationPath(normalized) ||
    isAuthPath(normalized)
  );
}

function touchesCriticalPathAt(path: string, extra: readonly string[], replaceBuiltIn: boolean): boolean {
  return (!replaceBuiltIn && isCriticalPath(path)) || extra.some((prefix) => matchesPrefix(path, prefix));
}

function toEpochMs(value: Date | number | string): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Whole, non-negative minutes waited, or 0 when the age is missing or unusable. */
function waitedMinutes(candidate: MergeQueueCandidate, fallbackNow: Date | number | string | undefined): number {
  let minutes = 0;
  if (typeof candidate.ageMinutes === "number" && Number.isFinite(candidate.ageMinutes) && candidate.ageMinutes > 0) {
    minutes = Math.floor(candidate.ageMinutes);
  }
  if (candidate.enqueuedAt !== undefined) {
    const enqueued = toEpochMs(candidate.enqueuedAt);
    const now = toEpochMs(candidate.now ?? fallbackNow ?? Date.now());
    if (enqueued !== null && now !== null && now > enqueued) {
      minutes = Math.max(minutes, Math.floor((now - enqueued) / 60000));
    }
  }
  return minutes;
}

function countOf(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/** Folds a single status or a list of statuses to the one with the highest weight. */
function pickCiStatus(
  raw: MergeQueueCiStatus | readonly MergeQueueCiStatus[] | undefined,
  weights: Readonly<Record<MergeQueueCiStatus, number>>,
): MergeQueueCiStatus | null {
  const list: readonly MergeQueueCiStatus[] = Array.isArray(raw) ? raw : [raw as MergeQueueCiStatus];
  let best: MergeQueueCiStatus | null = null;
  let bestWeight = -Infinity;
  for (const status of list) {
    if (typeof status !== "string" || !CI_STATUS_SET.has(status)) {
      throw new Error(`Unknown CI status: ${String(status)}`);
    }
    const weight = weights[status as MergeQueueCiStatus];
    if (
      weight > bestWeight ||
      (weight === bestWeight &&
        (best === null ||
          statusRank(status as MergeQueueCiStatus) < statusRank(best) ||
          (statusRank(status as MergeQueueCiStatus) === statusRank(best) && compareStrings(status, best) < 0)))
    ) {
      best = status as MergeQueueCiStatus;
      bestWeight = weight;
    }
  }
  return best;
}

function resolveWeights(overrides: Partial<Record<MergeQueueCiStatus, number>> | undefined): Record<MergeQueueCiStatus, number> {
  const weights: Record<MergeQueueCiStatus, number> = { ...CI_STATUS_WEIGHTS };
  for (const status of CI_STATUSES) {
    const value = overrides?.[status];
    if (value === undefined) continue;
    if (!Number.isFinite(value)) throw new Error(`Invalid CI weight for ${status}: ${String(value)}`);
    weights[status] = Math.trunc(value);
  }
  return weights;
}

function agePoints(minutes: number, maxAgeMinutes: number): number {
  if (minutes <= 0) return 0;
  return Math.min(AGE_POINTS_MAX, Math.floor((minutes * AGE_POINTS_MAX) / maxAgeMinutes));
}

function sizePoints(changedLines: number, freeChangedLines: number): number {
  if (changedLines <= freeChangedLines) return SIZE_POINTS_MAX;
  const span = Math.max(1, SIZE_LINE_CAP - freeChangedLines);
  const excess = changedLines - freeChangedLines;
  if (excess >= span) return 0;
  return Math.max(0, Math.round(SIZE_POINTS_MAX * (1 - excess / span)));
}

/**
 * Scores the candidates and returns them as a priority queue: highest score
 * first, ties broken by the ordinally smallest `id`. The input order never
 * affects the result and duplicate ids are rejected.
 */
export function scoreMergeQueue(
  candidates: readonly MergeQueueCandidate[],
  options: MergeQueueScoreOptions = {},
): ScoredMergeQueueCandidate[] {
  const maxAgeMinutes =
    options.maxAgeMinutes !== undefined && Number.isFinite(options.maxAgeMinutes) && options.maxAgeMinutes > 0
      ? Math.max(1, Math.floor(options.maxAgeMinutes))
      : DEFAULT_MAX_AGE_MINUTES;
  const freeChangedLines =
    options.freeChangedLines !== undefined && Number.isFinite(options.freeChangedLines) && options.freeChangedLines >= 0
      ? Math.floor(options.freeChangedLines)
      : DEFAULT_FREE_CHANGED_LINES;
  const replaceBuiltIn = options.criticalPathsMode === "replace";
  const weights = resolveWeights(options.ciWeights);
  const extraCritical = normalizeCriticalPaths(options.criticalPaths);

  if (!Array.isArray(candidates)) {
    throw new Error("Invalid candidates: expected an array of merge queue candidates");
  }

  const scored: ScoredMergeQueueCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== "object") {
      throw new Error("Invalid candidate: expected an object");
    }
    if (typeof candidate.id !== "string" || candidate.id.trim().length === 0) {
      throw new Error("Invalid candidate: id must be a non-empty string");
    }
    if (candidate.files !== undefined && !Array.isArray(candidate.files)) {
      throw new Error(`Invalid files for candidate ${candidate.id}: expected an array of paths`);
    }
    if (seen.has(candidate.id)) {
      throw new Error(`Duplicate merge queue candidate id: ${candidate.id}`);
    }
    seen.add(candidate.id);

    const rawFiles: readonly string[] = candidate.files ?? [];
    const files = [...new Set(rawFiles.map(normalizePath).filter((path: string) => path.length > 0))].sort(
      compareStrings,
    );
    const criticalFiles = files.filter((path) => touchesCriticalPathAt(path, extraCritical, replaceBuiltIn));
    const touchesCriticalPath = criticalFiles.length > 0;

    const ageMinutes = waitedMinutes(candidate, options.now);
    const added = countOf(candidate.linesAdded);
    const deleted = countOf(candidate.linesDeleted);
    const changedLines = added + deleted;
    const ciStatus = pickCiStatus(candidate.ciStatus ?? "pending", weights) ?? "pending";

    const breakdown: MergeQueueScoreBreakdown = {
      age: agePoints(ageMinutes, maxAgeMinutes),
      size: sizePoints(changedLines, freeChangedLines),
      criticalPaths: touchesCriticalPath ? CRITICAL_PATH_POINTS : 0,
      ciStatus: weights[ciStatus],
    };
    const raw = breakdown.age + breakdown.size + breakdown.criticalPaths + breakdown.ciStatus;
    const score = Math.max(0, Math.min(MAX_PRIORITY_SCORE, raw));

    scored.push({
      id: candidate.id,
      score,
      rank: 0,
      breakdown,
      files,
      criticalFiles,
      touchesCriticalPath,
      ageMinutes,
      changedLines,
      ciStatus,
    });
  }

  scored.sort((a, b) => b.score - a.score || compareStrings(a.id, b.id));
  scored.forEach((entry, index) => {
    entry.rank = index;
  });
  return scored;
}
