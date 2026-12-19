// Size-and-surface risk score for a pull request, plus split recommendations.
//
// Zero runtime dependencies. The score is a sum of integer points from four
// factors (diff size, file count, sensitive surfaces, test-to-source ratio),
// clamped to 0-100. Paths are normalised, merged and sorted ordinally, so the
// same changes always produce the same score, tier and recommendations.

import { isTestPath } from "./diff_stats.js";
import { isAuthPath, isMigrationPath } from "./pr_risk_explainer.js";

export interface PrFileChange {
  path: string;
  added: number;
  deleted: number;
}

export type SensitiveSurface = "ci" | "lockfile" | "migration" | "auth";
export type RiskTier = "low" | "medium" | "high" | "critical";

export interface PrRiskFactor {
  id: "size" | "files" | SensitiveSurface | "tests";
  points: number;
  detail: string;
}

export interface PrSplitRecommendation {
  /** Stable group key: a surface name, or `area:<name>` for ordinary code. */
  id: string;
  title: string;
  files: string[];
  changedLines: number;
}

export interface PrRiskResult {
  riskScore: number;
  riskTier: RiskTier;
  totals: { files: number; added: number; deleted: number; changedLines: number };
  /** Non-test files per sensitive surface; each file counts for one surface only. */
  surfaces: Record<SensitiveSurface, string[]>;
  /** Changed test lines per changed non-lockfile source line (4 decimals); null when no source lines changed. */
  testToSourceRatio: number | null;
  /** Factors that contributed points, in a fixed order. */
  factors: PrRiskFactor[];
  splitRecommendations: PrSplitRecommendation[];
}

export interface PrSplitOptions {
  /** Changed-line budget for ordinary code before it is split by area. */
  maxLinesPerPr?: number;
}

export const DEFAULT_MAX_LINES_PER_PR = 400;

/** Surfaces in precedence order: a file matching several is assigned to the first. */
const SURFACES: readonly SensitiveSurface[] = ["ci", "lockfile", "migration", "auth"];
const SURFACE_POINTS: Record<SensitiveSurface, number> = { ci: 10, lockfile: 5, migration: 15, auth: 15 };
const SURFACE_TITLES: Record<SensitiveSurface, string> = {
  ci: "CI workflow changes",
  lockfile: "Dependency lockfile updates",
  migration: "Database migrations",
  auth: "Auth changes",
};

/** [upper bound inclusive, points]; values above the last bound get `max`. */
const SIZE_STEPS: ReadonlyArray<readonly [number, number]> = [[50, 0], [200, 10], [400, 20], [800, 30]];
const SIZE_MAX_POINTS = 40;
const FILE_STEPS: ReadonlyArray<readonly [number, number]> = [[5, 0], [15, 5], [30, 10]];
const FILE_MAX_POINTS = 15;

const LOCKFILES = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock",
  "cargo.lock", "gemfile.lock", "poetry.lock", "pipfile.lock", "uv.lock", "composer.lock", "go.sum",
  "podfile.lock", "pubspec.lock", "mix.lock", "flake.lock", "packages.lock.json", "gradle.lockfile",
]);
const CI_FILES = new Set([
  ".gitlab-ci.yml", ".travis.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", "jenkinsfile",
]);
const CI_DIRS = [".github/workflows/", ".circleci/", ".buildkite/"];
/** Conventional roots skipped when naming the area a file belongs to. */
const AREA_ROOTS = new Set(["src", "lib", "app", "apps", "packages", "test", "tests", "spec", "__tests__"]);
const ROOT_AREA = "(root)";

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function stepPoints(value: number, steps: ReadonlyArray<readonly [number, number]>, max: number): number {
  for (const [bound, points] of steps) if (value <= bound) return points;
  return max;
}

export function isLockfilePath(path: string): boolean {
  return LOCKFILES.has(baseName(normalizePath(path)).toLowerCase());
}

export function isCiWorkflowPath(path: string): boolean {
  const lower = normalizePath(path).toLowerCase();
  return CI_FILES.has(lower) || CI_DIRS.some((dir) => lower.startsWith(dir));
}

function surfaceOf(path: string): SensitiveSurface | null {
  if (isTestPath(path)) return null;
  if (isCiWorkflowPath(path)) return "ci";
  if (isLockfilePath(path)) return "lockfile";
  if (isMigrationPath(path)) return "migration";
  if (isAuthPath(path)) return "auth";
  return null;
}

/** First meaningful directory of a path, skipping conventional roots like `src/` or `tests/`. */
function areaOf(path: string): string {
  const dirs = path.split("/").slice(0, -1);
  return dirs.find((dir) => !AREA_ROOTS.has(dir.toLowerCase())) ?? ROOT_AREA;
}

function assertLineCount(value: number, field: string, path: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${field} count for ${path}: expected a non-negative integer, got ${value}`);
  }
}

/** Validates, normalises and merges duplicate paths, sorted ordinally by path. */
function normalizeChanges(files: readonly PrFileChange[]): PrFileChange[] {
  const merged = new Map<string, PrFileChange>();
  for (const file of files) {
    const path = normalizePath(file.path);
    if (path.length === 0) throw new Error("Invalid file change: path is empty");
    assertLineCount(file.added, "added", path);
    assertLineCount(file.deleted, "deleted", path);
    const existing = merged.get(path);
    if (existing) {
      existing.added += file.added;
      existing.deleted += file.deleted;
    } else {
      merged.set(path, { path, added: file.added, deleted: file.deleted });
    }
  }
  return [...merged.values()].sort((a, b) => comparePaths(a.path, b.path));
}

function changedLines(file: PrFileChange): number {
  return file.added + file.deleted;
}

function sumLines(files: readonly PrFileChange[]): number {
  return files.reduce((sum, file) => sum + changedLines(file), 0);
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/**
 * Groups changes into independently reviewable PRs: one per touched sensitive
 * surface, plus ordinary code (tests included) split by area when it exceeds
 * `maxLinesPerPr`. Returns an empty list when the PR is already one group.
 */
export function recommendPrSplits(
  files: readonly PrFileChange[],
  options: PrSplitOptions = {},
): PrSplitRecommendation[] {
  const maxLines = Math.max(1, Math.floor(options.maxLinesPerPr ?? DEFAULT_MAX_LINES_PER_PR));
  const changes = normalizeChanges(files);

  const bySurface = new Map<SensitiveSurface, PrFileChange[]>();
  const ordinary: PrFileChange[] = [];
  for (const change of changes) {
    const surface = surfaceOf(change.path);
    if (surface === null) ordinary.push(change);
    else bySurface.set(surface, [...(bySurface.get(surface) ?? []), change]);
  }

  const groups: PrSplitRecommendation[] = [];
  const addGroup = (id: string, title: string, members: readonly PrFileChange[]): void => {
    groups.push({ id, title, files: members.map((m) => m.path), changedLines: sumLines(members) });
  };

  for (const surface of SURFACES) {
    const members = bySurface.get(surface);
    if (members) addGroup(surface, SURFACE_TITLES[surface], members);
  }

  if (sumLines(ordinary) > maxLines) {
    const byArea = new Map<string, PrFileChange[]>();
    for (const change of ordinary) {
      const area = areaOf(change.path);
      byArea.set(area, [...(byArea.get(area) ?? []), change]);
    }
    for (const area of [...byArea.keys()].sort(comparePaths)) {
      addGroup(`area:${area}`, `Changes in ${area}`, byArea.get(area) ?? []);
    }
  } else if (ordinary.length > 0) {
    addGroup("area:core", "Core changes", ordinary);
  }

  return groups.length > 1 ? groups : [];
}

function tierFor(score: number): RiskTier {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "medium";
  return "low";
}

/** Scores a PR's risk from its per-file line changes. */
export function scorePrRisk(files: readonly PrFileChange[], options: PrSplitOptions = {}): PrRiskResult {
  const changes = normalizeChanges(files);
  const added = changes.reduce((sum, file) => sum + file.added, 0);
  const deleted = changes.reduce((sum, file) => sum + file.deleted, 0);
  const totalLines = added + deleted;
  const factors: PrRiskFactor[] = [];

  const sizePoints = stepPoints(totalLines, SIZE_STEPS, SIZE_MAX_POINTS);
  if (sizePoints > 0) factors.push({ id: "size", points: sizePoints, detail: plural(totalLines, "changed line") });

  const filePoints = stepPoints(changes.length, FILE_STEPS, FILE_MAX_POINTS);
  if (filePoints > 0) factors.push({ id: "files", points: filePoints, detail: plural(changes.length, "changed file") });

  const surfaces: Record<SensitiveSurface, string[]> = { ci: [], lockfile: [], migration: [], auth: [] };
  for (const change of changes) {
    const surface = surfaceOf(change.path);
    if (surface !== null) surfaces[surface].push(change.path);
  }
  for (const surface of SURFACES) {
    const touched = surfaces[surface];
    if (touched.length > 0) {
      factors.push({
        id: surface,
        points: SURFACE_POINTS[surface],
        detail: `${SURFACE_TITLES[surface]} in ${plural(touched.length, "file")}`,
      });
    }
  }

  // Lockfiles are generated, so they count as neither tests nor source.
  const testLines = sumLines(changes.filter((change) => isTestPath(change.path)));
  const sourceLines = sumLines(changes.filter((change) => !isTestPath(change.path) && !isLockfilePath(change.path)));
  const testToSourceRatio = sourceLines > 0 ? round4(testLines / sourceLines) : null;
  if (testToSourceRatio !== null && testToSourceRatio < 0.5) {
    const points = testToSourceRatio === 0 ? 15 : testToSourceRatio < 0.25 ? 10 : 5;
    factors.push({ id: "tests", points, detail: `test-to-source line ratio ${testToSourceRatio}` });
  }

  const riskScore = Math.min(100, factors.reduce((sum, factor) => sum + factor.points, 0));
  return {
    riskScore,
    riskTier: tierFor(riskScore),
    totals: { files: changes.length, added, deleted, changedLines: totalLines },
    surfaces,
    testToSourceRatio,
    factors,
    splitRecommendations: recommendPrSplits(changes, options),
  };
}
