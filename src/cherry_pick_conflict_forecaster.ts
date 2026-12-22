// Forecasts which files of a commit are likely to conflict when cherry-picked
// onto a target branch, by comparing the line ranges the commit touches with
// the line ranges changed on the target branch since the commits diverged.
//
// Ranges are 1-based and inclusive, expressed in the shared base file. For each
// file the commit touches, the forecast is:
//   - "conflict": a target change intersects one of the commit's ranges;
//   - "adjacent": a target change only touches a commit range end-to-end
//                 (git treats abutting hunks as a conflict, so this is risky);
//   - "clean":    no target change on the file comes within one line.
// The module has zero runtime dependencies and its output does not depend on
// input order.

export interface LineRange {
  start: number;
  end: number;
}

export interface FileChange {
  path: string;
  ranges: LineRange[];
}

export interface CherryPickCommit {
  sha: string;
  changes: FileChange[];
}

export interface TargetChange extends FileChange {
  // Identifies the target-branch change, e.g. a commit sha.
  id: string;
}

export type ConflictStatus = "conflict" | "adjacent" | "clean";

export interface CherryPickConflictForecast {
  commit: string;
  path: string;
  status: ConflictStatus;
  // Merged intersections of the commit's and the target's ranges.
  overlaps: LineRange[];
  // Ids of target changes that intersect or abut the commit's ranges, sorted.
  conflictingChanges: string[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateChange({ path, ranges }: FileChange): void {
  if (path === "") throw new Error("File path must not be empty");
  for (const { start, end } of ranges) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new Error(`Invalid line range ${start}-${end} for ${path}`);
    }
  }
}

function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  const merged: LineRange[] = [];
  for (const range of [...ranges].sort((x, y) => x.start - y.start || x.end - y.end)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

// Collapses the commit's file changes into one merged range list per path.
function indexCommit(changes: readonly FileChange[]): Map<string, LineRange[]> {
  const files = new Map<string, LineRange[]>();
  for (const change of changes) {
    validateChange(change);
    files.set(change.path, mergeRanges([...(files.get(change.path) ?? []), ...change.ranges]));
  }
  return files;
}

function intersect(a: LineRange, b: LineRange): LineRange | null {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return start <= end ? { start, end } : null;
}

function abuts(a: LineRange, b: LineRange): boolean {
  return a.end + 1 === b.start || b.end + 1 === a.start;
}

// Forecasts conflicts for every file the commit touches, sorted by path.
// Target changes on files the commit does not touch are ignored. Throws on an
// empty commit sha, empty paths or target ids, and invalid line ranges.
export function forecastCherryPickConflicts(
  commit: CherryPickCommit,
  targetChanges: readonly TargetChange[],
): CherryPickConflictForecast[] {
  if (commit.sha === "") throw new Error("Commit sha must not be empty");
  const commitFiles = indexCommit(commit.changes);

  const targetsByPath = new Map<string, TargetChange[]>();
  for (const change of targetChanges) {
    if (change.id === "") throw new Error("Target change id must not be empty");
    validateChange(change);
    targetsByPath.set(change.path, [...(targetsByPath.get(change.path) ?? []), change]);
  }

  return [...commitFiles.keys()].sort(compareStrings).map((path) => {
    const commitRanges = commitFiles.get(path) as LineRange[];
    const overlaps: LineRange[] = [];
    const intersecting = new Set<string>();
    const abutting = new Set<string>();
    for (const target of targetsByPath.get(path) ?? []) {
      for (const ours of commitRanges) {
        for (const theirs of target.ranges) {
          const overlap = intersect(ours, theirs);
          if (overlap !== null) {
            overlaps.push(overlap);
            intersecting.add(target.id);
          } else if (abuts(ours, theirs)) {
            abutting.add(target.id);
          }
        }
      }
    }

    const status: ConflictStatus = intersecting.size > 0 ? "conflict" : abutting.size > 0 ? "adjacent" : "clean";
    return {
      commit: commit.sha,
      path,
      status,
      overlaps: mergeRanges(overlaps),
      conflictingChanges: [...new Set([...intersecting, ...abutting])].sort(compareStrings),
    };
  });
}
