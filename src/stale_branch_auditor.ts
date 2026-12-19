// Deterministic stale-branch auditing against an injected reference clock.
//
// Each branch is classified into exactly one bucket:
//   - protected:            matches the protected list; never proposed for deletion
//   - mergedSafeToDelete:   already merged into the default branch
//   - staleUnmerged:        not merged and idle for at least `staleAfterMs`
//   - active:               not merged and touched more recently than that
//
// The reference clock is explicit: callers pass `now`. This module has zero
// runtime dependencies, performs no I/O and never mutates its inputs. Every
// bucket is sorted by branch name, so the same input always produces the same
// output regardless of input order.

export interface BranchInfo {
  name: string;
  /** Time of the branch tip commit in epoch milliseconds. */
  lastCommitAt: number;
  /** Whether the branch is fully merged into the default branch. */
  merged: boolean;
}

export interface StaleBranchAuditOptions {
  /** Reference clock in epoch milliseconds; commits after it are rejected. */
  now: number;
  /** Minimum idle time in milliseconds for an unmerged branch to be stale. */
  staleAfterMs: number;
  /**
   * Branch names that must never be proposed for deletion. An entry ending in
   * `*` matches every branch starting with the preceding prefix.
   */
  protectedBranches?: readonly string[];
}

export interface AuditedBranch {
  name: string;
  lastCommitAt: number;
  merged: boolean;
  /** now - lastCommitAt in milliseconds. */
  ageMs: number;
}

export interface StaleBranchAuditReport {
  now: number;
  staleAfterMs: number;
  totalBranches: number;
  protected: AuditedBranch[];
  mergedSafeToDelete: AuditedBranch[];
  staleUnmerged: AuditedBranch[];
  active: AuditedBranch[];
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateOptions(options: StaleBranchAuditOptions): void {
  if (!Number.isFinite(options.now)) {
    throw new RangeError(`Invalid reference clock: ${options.now}`);
  }
  if (!Number.isFinite(options.staleAfterMs) || options.staleAfterMs < 0) {
    throw new RangeError(`Invalid staleAfterMs: ${options.staleAfterMs}`);
  }
  for (const pattern of options.protectedBranches ?? []) {
    if (typeof pattern !== "string" || pattern.length === 0) {
      throw new TypeError("protectedBranches entries must be non-empty strings");
    }
  }
}

function validateBranch(branch: BranchInfo, now: number): void {
  if (typeof branch.name !== "string" || branch.name.length === 0) {
    throw new TypeError("Branch name must be a non-empty string");
  }
  const name = JSON.stringify(branch.name);
  if (!Number.isFinite(branch.lastCommitAt)) {
    throw new RangeError(`Invalid lastCommitAt for branch ${name}: ${branch.lastCommitAt}`);
  }
  if (branch.lastCommitAt > now) {
    throw new RangeError(
      `Branch ${name} commit at ${branch.lastCommitAt} is after the reference clock ${now}`,
    );
  }
  if (typeof branch.merged !== "boolean") {
    throw new TypeError(`Invalid merged flag for branch ${name}: ${String(branch.merged)}`);
  }
}

function isProtected(name: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
  );
}

/**
 * Classifies every branch into protected, merged-safe-to-delete,
 * stale-unmerged or active. A branch is stale once its age reaches
 * `staleAfterMs` (inclusive). Duplicate branch names throw.
 */
export function auditStaleBranches(
  branches: readonly BranchInfo[],
  options: StaleBranchAuditOptions,
): StaleBranchAuditReport {
  validateOptions(options);
  const patterns = options.protectedBranches ?? [];
  const report: StaleBranchAuditReport = {
    now: options.now,
    staleAfterMs: options.staleAfterMs,
    totalBranches: branches.length,
    protected: [],
    mergedSafeToDelete: [],
    staleUnmerged: [],
    active: [],
  };

  const seenNames = new Set<string>();
  for (const branch of branches) {
    validateBranch(branch, options.now);
    if (seenNames.has(branch.name)) {
      throw new Error(`Duplicate branch ${JSON.stringify(branch.name)}`);
    }
    seenNames.add(branch.name);

    const audited: AuditedBranch = {
      name: branch.name,
      lastCommitAt: branch.lastCommitAt,
      merged: branch.merged,
      ageMs: options.now - branch.lastCommitAt,
    };
    if (isProtected(branch.name, patterns)) {
      report.protected.push(audited);
    } else if (branch.merged) {
      report.mergedSafeToDelete.push(audited);
    } else if (audited.ageMs >= options.staleAfterMs) {
      report.staleUnmerged.push(audited);
    } else {
      report.active.push(audited);
    }
  }

  for (const bucket of [
    report.protected,
    report.mergedSafeToDelete,
    report.staleUnmerged,
    report.active,
  ]) {
    bucket.sort((a, b) => compareCodeUnits(a.name, b.name));
  }
  return report;
}
