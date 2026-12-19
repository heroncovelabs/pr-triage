// Pre-merge conflict detection for a batch of parallel Verified Swarm PR branches.
//
// Every pair of branches is compared file by file. Two branches writing the
// same file conflict in one of three ways:
//   - "lockfile":     both touch the same dependency lockfile, which is
//                     regenerated wholesale and never merges cleanly;
//   - "hunk_overlap": their changed line ranges intersect (a change without
//                     hunks is treated as a whole-file rewrite);
//   - "file_overlap": they write the same file in disjoint line ranges.
// Every conflict kind keeps two branches out of the same merge wave. The module
// has zero runtime dependencies and its output does not depend on input order.

// Inclusive, 1-based line range of a changed hunk.
export interface LineRange {
  start: number;
  end: number;
}

export interface FileChange {
  // Repository-relative path written by the branch.
  path: string;
  // Changed line ranges; omitted or empty means the whole file is rewritten.
  hunks?: readonly LineRange[];
}

export interface SwarmBranch {
  id: string;
  changes: readonly FileChange[];
}

export type ConflictKind = "lockfile" | "hunk_overlap" | "file_overlap";

export interface SwarmConflict {
  // Branch ids, with a < b.
  a: string;
  b: string;
  path: string;
  kind: ConflictKind;
  // Intersections of the two branches' hunks; empty unless kind is
  // "hunk_overlap", and also empty when both branches rewrite the whole file.
  overlaps: LineRange[];
}

export interface SwarmConflictReport {
  conflicts: SwarmConflict[];
  // Branches that conflict with no other branch in the batch, sorted.
  conflictFree: string[];
}

const LOCKFILE_NAMES = new Set([
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pipfile.lock",
  "pnpm-lock.yaml",
  "poetry.lock",
  "uv.lock",
  "yarn.lock",
]);

// Hunks for one file; null means a whole-file write.
type FileHunks = LineRange[] | null;

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function isLockfile(path: string): boolean {
  const name = normalizePath(path).split("/").pop() ?? "";
  return LOCKFILE_NAMES.has(name.toLowerCase());
}

function validateRange(branchId: string, path: string, range: LineRange): void {
  const { start, end } = range;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    throw new RangeError(`Invalid hunk ${start}-${end} for ${path} in branch ${branchId}`);
  }
}

// Collapses a branch's changes into one hunk list per normalized path.
function indexBranch(branch: SwarmBranch): Map<string, FileHunks> {
  const files = new Map<string, FileHunks>();
  for (const change of branch.changes) {
    const path = normalizePath(change.path);
    if (path === "") continue;
    const hunks = change.hunks ?? [];
    hunks.forEach((range) => validateRange(branch.id, path, range));
    const existing = files.get(path);
    if (existing === null || hunks.length === 0) {
      files.set(path, null);
    } else {
      files.set(path, [...(existing ?? []), ...hunks.map(({ start, end }) => ({ start, end }))]);
    }
  }
  return files;
}

function compareRanges(a: LineRange, b: LineRange): number {
  return a.start - b.start || a.end - b.end;
}

// Sorted, merged intersections of two hunk lists (null = whole file).
function intersectHunks(a: FileHunks, b: FileHunks): LineRange[] {
  if (a === null && b === null) return [];
  if (a === null) return mergeRanges(b as LineRange[]);
  if (b === null) return mergeRanges(a);
  const result: LineRange[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (start <= end) result.push({ start, end });
    }
  }
  return mergeRanges(result);
}

function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  const merged: LineRange[] = [];
  for (const range of [...ranges].sort(compareRanges)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function classify(path: string, a: FileHunks, b: FileHunks): ConflictKind {
  if (isLockfile(path)) return "lockfile";
  if (a === null || b === null) return "hunk_overlap";
  return intersectHunks(a, b).length > 0 ? "hunk_overlap" : "file_overlap";
}

// Finds every pairwise conflict in the batch. Throws on duplicate branch ids
// or invalid hunk ranges.
export function detectSwarmConflicts(branches: readonly SwarmBranch[]): SwarmConflictReport {
  const indexed = new Map<string, Map<string, FileHunks>>();
  for (const branch of branches) {
    if (indexed.has(branch.id)) {
      throw new Error(`Duplicate branch id: ${branch.id}`);
    }
    indexed.set(branch.id, indexBranch(branch));
  }

  const ids = [...indexed.keys()].sort(compareStrings);
  const conflicts: SwarmConflict[] = [];
  const conflicted = new Set<string>();
  for (let i = 0; i < ids.length; i++) {
    const filesA = indexed.get(ids[i]) as Map<string, FileHunks>;
    for (let j = i + 1; j < ids.length; j++) {
      const filesB = indexed.get(ids[j]) as Map<string, FileHunks>;
      const shared = [...filesA.keys()].filter((path) => filesB.has(path)).sort(compareStrings);
      for (const path of shared) {
        const hunksA = filesA.get(path) as FileHunks;
        const hunksB = filesB.get(path) as FileHunks;
        const kind = classify(path, hunksA, hunksB);
        conflicts.push({
          a: ids[i],
          b: ids[j],
          path,
          kind,
          overlaps: kind === "hunk_overlap" ? intersectHunks(hunksA, hunksB) : [],
        });
        conflicted.add(ids[i]);
        conflicted.add(ids[j]);
      }
    }
  }

  return { conflicts, conflictFree: ids.filter((id) => !conflicted.has(id)) };
}

// Groups branches into merge waves such that no two branches in a wave
// conflict. Branches are placed greedily, most-conflicted first (ties broken
// by id), into the earliest wave holding none of their conflicting peers.
// Each wave is sorted by id.
export function partitionMergeWaves(branches: readonly SwarmBranch[]): string[][] {
  const { conflicts } = detectSwarmConflicts(branches);
  const peers = new Map<string, Set<string>>(branches.map((branch) => [branch.id, new Set<string>()]));
  for (const { a, b } of conflicts) {
    (peers.get(a) as Set<string>).add(b);
    (peers.get(b) as Set<string>).add(a);
  }

  const ordered = [...peers.keys()].sort(
    (x, y) => (peers.get(y) as Set<string>).size - (peers.get(x) as Set<string>).size || compareStrings(x, y),
  );
  const waves: string[][] = [];
  for (const id of ordered) {
    const blockers = peers.get(id) as Set<string>;
    const wave = waves.find((members) => members.every((member) => !blockers.has(member)));
    if (wave) {
      wave.push(id);
    } else {
      waves.push([id]);
    }
  }
  return waves.map((wave) => wave.sort(compareStrings));
}
