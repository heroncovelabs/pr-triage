// Deterministic stale-branch detection.
//
// Every branch carries the timestamp of its last commit; the detector compares
// that timestamp against an explicit reference clock (`now`, epoch
// milliseconds) and a configurable staleness threshold, then returns a
// finding for every branch that has gone stale.
//
// The staleness reference is the base branch: unless an explicit `now` is
// passed, the clock is the base branch's own last-commit timestamp, so a
// branch is stale relative to how long it has been idle since the base last
// moved. When no branch named `baseBranch` is present in the input, the most
// recently updated branch supplies the reference instead (an empty input
// yields no findings). The result therefore depends only on the inputs and
// never on the machine clock.
//
// A branch is stale when the number of milliseconds between its last commit
// and the staleness reference is greater than or equal to the threshold
// (inclusive). The base branch itself is never reported, and every reported
// finding has ageMs === 0 when its last commit is exactly at the reference
// clock (possible only with an explicit `now` or when it is the fallback
// reference). The module has zero runtime dependencies, performs no I/O and
// never mutates its inputs. Findings are sorted by branch name (code unit
// order), so the same input always produces the same output regardless of
// input order.

/** Branch under inspection. */
export interface BranchInput {
  /** Unique branch name, e.g. "feature/login". */
  name: string;
  /** Time of the branch tip commit: epoch milliseconds or an ISO-8601 string. */
  lastCommitAt: number | string;
}

/** Threshold and reference configuration. */
export interface BranchStalenessOptions {
  /** Staleness threshold in milliseconds (inclusive). Default: 30 days. */
  thresholdMs?: number;
  /**
   * Name of the base (default) branch. When `now` is omitted, this branch's
   * last commit anchors the staleness clock. Default: "main".
   */
  baseBranch?: string;
  /**
   * Explicit reference clock in epoch milliseconds. When supplied it takes
   * precedence over the base branch timestamp. Must be finite.
   */
  now?: number;
}

/** Staleness verdict for one branch. */
export interface StaleBranchFinding {
  /** Branch name. */
  name: string;
  /** The branch's last commit timestamp, normalised to epoch milliseconds. */
  lastCommitAt: number;
  /** Reference clock the branch was compared against, epoch milliseconds. */
  now: number;
  /** now - lastCommitAt, in milliseconds. Always >= 0. */
  ageMs: number;
  /** Whole days of staleness: ageMs floored to 86_400_000 ms units. */
  ageDays: number;
  /** Threshold the age was compared against, in milliseconds. */
  thresholdMs: number;
  /** Age as a multiple of the threshold; 0 when thresholdMs is 0. */
  stalenessRatio: number;
}

export const DAY_MS = 86_400_000;
export const DEFAULT_STALE_AFTER_MS = 30 * DAY_MS;
export const DEFAULT_BASE_BRANCH = "main";

interface ResolvedOptions {
  thresholdMs: number;
  baseBranch: string;
  now: number | undefined;
}

interface NormalizedBranch {
  name: string;
  lastCommitAt: number;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function resolveOptions(options: BranchStalenessOptions | undefined): ResolvedOptions {
  const thresholdMs = options?.thresholdMs ?? DEFAULT_STALE_AFTER_MS;
  const baseBranch = options?.baseBranch ?? DEFAULT_BASE_BRANCH;
  const now = options?.now;
  if (typeof thresholdMs !== "number" || !Number.isFinite(thresholdMs) || thresholdMs < 0) {
    throw new RangeError(
      `thresholdMs must be a finite non-negative number, got ${String(thresholdMs)}`,
    );
  }
  if (typeof baseBranch !== "string" || baseBranch.length === 0) {
    throw new TypeError(`baseBranch must be a non-empty string, got ${JSON.stringify(baseBranch)}`);
  }
  if (now !== undefined && (typeof now !== "number" || !Number.isFinite(now))) {
    throw new RangeError(`now must be a finite number, got ${String(now)}`);
  }
  return { thresholdMs, baseBranch, now };
}

function normalizeTimestamp(value: number | string, label: string): number {
  const ms = typeof value === "string" ? Date.parse(value) : value;
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new RangeError(`Invalid lastCommitAt for ${label}: ${String(value)}`);
  }
  return ms;
}

function normalizeBranches(branches: readonly BranchInput[]): NormalizedBranch[] {
  const seen = new Set<string>();
  const out: NormalizedBranch[] = [];
  for (const branch of branches) {
    const name = branch?.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new TypeError("Branch name must be a non-empty string");
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate branch ${JSON.stringify(name)}`);
    }
    seen.add(name);
    out.push({
      name,
      lastCommitAt: normalizeTimestamp(branch.lastCommitAt, `branch ${JSON.stringify(name)}`),
    });
  }
  return out;
}

function resolveReferenceNow(
  normalized: readonly NormalizedBranch[],
  options: ResolvedOptions,
): number | undefined {
  if (options.now !== undefined) return options.now;
  const base = normalized.find((b) => b.name === options.baseBranch);
  if (base !== undefined) return base.lastCommitAt;
  if (normalized.length === 0) return undefined;
  return normalized.reduce(
    (max, b) => (b.lastCommitAt > max ? b.lastCommitAt : max),
    normalized[0].lastCommitAt,
  );
}

/**
 * Detects stale branches: returns a finding for every non-base branch whose
 * age relative to the staleness reference is greater than or equal to the
 * threshold, sorted by branch name (code unit order). Empty input returns an
 * empty list. Duplicate branch names, invalid timestamps, invalid options and
 * commits after the reference clock throw.
 */
export function detectStaleBranches(
  branches: readonly BranchInput[],
  options: BranchStalenessOptions = {},
): StaleBranchFinding[] {
  const resolved = resolveOptions(options);
  const normalized = normalizeBranches(branches);
  const referenceNow = resolveReferenceNow(normalized, resolved);
  if (referenceNow === undefined) return [];

  const findings: StaleBranchFinding[] = [];
  for (const branch of normalized) {
    const label = JSON.stringify(branch.name);
    if (branch.lastCommitAt > referenceNow) {
      throw new RangeError(
        `Branch ${label} commit at ${branch.lastCommitAt} is after the reference clock ${referenceNow}`,
      );
    }
    if (branch.name === resolved.baseBranch) continue;
    const ageMs = referenceNow - branch.lastCommitAt;
    if (ageMs < resolved.thresholdMs) continue;
    findings.push({
      name: branch.name,
      lastCommitAt: branch.lastCommitAt,
      now: referenceNow,
      ageMs,
      ageDays: Math.floor(ageMs / DAY_MS),
      thresholdMs: resolved.thresholdMs,
      stalenessRatio: resolved.thresholdMs === 0 ? 0 : ageMs / resolved.thresholdMs,
    });
  }
  findings.sort((a, b) => compareCodeUnits(a.name, b.name));
  return findings;
}
