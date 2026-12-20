// Revert-risk score for a pull request.
//
// Zero runtime dependencies. The score is a sum of integer points from three
// factors (changed-file breadth, touched core modules, prior revert history),
// clamped to 0-100 and mapped to a fixed tier. Paths are normalised, deduplicated
// and sorted ordinally, so the same inputs always produce the same result.

export interface RevertRiskPullRequest {
  /** Changed file paths; duplicates and `./` prefixes are ignored. */
  files: readonly string[];
}

export interface RevertRecord {
  /** Identifier of the reverted change (PR number, commit SHA, ...). */
  id: string;
  /** Files the reverted change touched. */
  files: readonly string[];
}

export type RevertRiskTier = "low" | "medium" | "high" | "critical";

export interface RevertRiskFactor {
  id: "breadth" | "core" | "history";
  points: number;
  detail: string;
}

export interface RevertRiskResult {
  score: number;
  tier: RevertRiskTier;
  /** Normalised, deduplicated changed files, sorted ordinally. */
  files: string[];
  /** Configured core modules touched by the PR, sorted ordinally. */
  coreModulesTouched: string[];
  /** Ids of prior reverts sharing at least one file with the PR, sorted ordinally. */
  matchingReverts: string[];
  /** PR files that appeared in a prior revert, sorted ordinally. */
  previouslyRevertedFiles: string[];
  /** Factors that contributed points, in a fixed order. */
  factors: RevertRiskFactor[];
}

export interface RevertRiskOptions {
  /**
   * Core module prefixes. A prefix ending in `/` matches files under that
   * directory; any other prefix matches that exact file or directory.
   */
  coreModules?: readonly string[];
}

export const DEFAULT_CORE_MODULES: readonly string[] = ["src/core/", "src/kernel/", "src/shared/", "lib/core/"];

/** [upper bound inclusive, points]; values above the last bound get the max. */
const BREADTH_STEPS: ReadonlyArray<readonly [number, number]> = [[3, 0], [10, 10], [25, 20], [50, 30]];
const BREADTH_MAX_POINTS = 40;
const CORE_POINTS_EACH = 15;
const CORE_MAX_POINTS = 30;
const HISTORY_POINTS_EACH = 10;
const HISTORY_MAX_POINTS = 30;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Validates, normalises, deduplicates and sorts a list of paths. */
function normalizeFiles(files: readonly string[], context: string): string[] {
  if (!Array.isArray(files)) throw new Error(`Invalid ${context}: files must be an array`);
  const unique = new Set<string>();
  for (const file of files) {
    if (typeof file !== "string") throw new Error(`Invalid ${context}: file paths must be strings`);
    const path = normalizePath(file);
    if (path.length === 0) throw new Error(`Invalid ${context}: file path is empty`);
    unique.add(path);
  }
  return [...unique].sort(compareStrings);
}

function matchesModule(path: string, module: string): boolean {
  return module.endsWith("/") ? path.startsWith(module) : path === module || path.startsWith(`${module}/`);
}

function breadthPoints(fileCount: number): number {
  for (const [bound, points] of BREADTH_STEPS) if (fileCount <= bound) return points;
  return BREADTH_MAX_POINTS;
}

function tierFor(score: number): RevertRiskTier {
  if (score >= 70) return "critical";
  if (score >= 45) return "high";
  if (score >= 20) return "medium";
  return "low";
}

/** Scores how likely a PR is to be reverted, given prior reverts in the repository. */
export function scoreRevertRisk(
  pullRequest: RevertRiskPullRequest,
  history: readonly RevertRecord[] = [],
  options: RevertRiskOptions = {},
): RevertRiskResult {
  const files = normalizeFiles(pullRequest.files, "pull request");
  const fileSet = new Set(files);
  const coreModules = [...new Set((options.coreModules ?? DEFAULT_CORE_MODULES).map(normalizePath))]
    .filter((module) => module.length > 0)
    .sort(compareStrings);
  const factors: RevertRiskFactor[] = [];

  const breadth = breadthPoints(files.length);
  if (breadth > 0) factors.push({ id: "breadth", points: breadth, detail: plural(files.length, "changed file") });

  const coreModulesTouched = coreModules.filter((module) => files.some((path) => matchesModule(path, module)));
  if (coreModulesTouched.length > 0) {
    factors.push({
      id: "core",
      points: Math.min(CORE_MAX_POINTS, coreModulesTouched.length * CORE_POINTS_EACH),
      detail: `touches ${plural(coreModulesTouched.length, "core module")}: ${coreModulesTouched.join(", ")}`,
    });
  }

  const matching = new Set<string>();
  const revertedFiles = new Set<string>();
  for (const record of history) {
    const overlap = normalizeFiles(record.files, `revert record ${record.id}`).filter((path) => fileSet.has(path));
    if (overlap.length === 0) continue;
    matching.add(record.id);
    for (const path of overlap) revertedFiles.add(path);
  }
  const matchingReverts = [...matching].sort(compareStrings);
  const previouslyRevertedFiles = [...revertedFiles].sort(compareStrings);
  if (matchingReverts.length > 0) {
    factors.push({
      id: "history",
      points: Math.min(HISTORY_MAX_POINTS, matchingReverts.length * HISTORY_POINTS_EACH),
      detail: `${plural(previouslyRevertedFiles.length, "file")} previously reverted in ${plural(matchingReverts.length, "change")}`,
    });
  }

  const score = Math.min(100, factors.reduce((sum, factor) => sum + factor.points, 0));
  return {
    score,
    tier: tierFor(score),
    files,
    coreModulesTouched,
    matchingReverts,
    previouslyRevertedFiles,
    factors,
  };
}

export interface RevertRiskScorerInput {
  pullRequest: RevertRiskPullRequest;
  history?: readonly RevertRecord[];
}

export interface RevertRiskScorerTool {
  name: string;
  description: string;
  /** JSON Schema describing `RevertRiskScorerInput`. */
  inputSchema: Record<string, unknown>;
  run(input: RevertRiskScorerInput): RevertRiskResult;
}

const FILE_LIST_SCHEMA = { type: "array", items: { type: "string", minLength: 1 } };

/** Wraps `scoreRevertRisk` as a self-describing tool with fixed core-module options. */
export function buildRevertRiskScorerTool(options: RevertRiskOptions = {}): RevertRiskScorerTool {
  return {
    name: "revert_risk_scorer",
    description:
      "Scores pull-request revert risk from changed-file breadth, touched core modules and prior revert history.",
    inputSchema: {
      type: "object",
      required: ["pullRequest"],
      properties: {
        pullRequest: { type: "object", required: ["files"], properties: { files: FILE_LIST_SCHEMA } },
        history: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "files"],
            properties: { id: { type: "string" }, files: FILE_LIST_SCHEMA },
          },
        },
      },
    },
    run(input: RevertRiskScorerInput): RevertRiskResult {
      if (input === null || typeof input !== "object" || input.pullRequest === null || typeof input.pullRequest !== "object") {
        throw new Error("Invalid input: pullRequest is required");
      }
      return scoreRevertRisk(input.pullRequest, input.history ?? [], options);
    },
  };
}
