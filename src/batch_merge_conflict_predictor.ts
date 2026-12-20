// Predicts merge conflicts across a batch of open pull requests from their
// unified diffs and proposes a merge order that never merges two conflicting
// PRs in the same wave.
//
// Every pair of PRs is compared per base file (the pre-change path, so renames
// still line up with edits to the original file). Two PRs touching the same
// file conflict in one of two ways:
//   - "textual":   their changed base-line ranges intersect, or either PR adds,
//                  deletes or rewrites the whole file (no hunks, e.g. binary);
//   - "same_file": they edit the same file in disjoint line ranges, which
//                  usually merges cleanly but is still worth sequencing.
// Pure insertions are anchored to the base line they follow. The module has
// zero runtime dependencies and its output does not depend on input order.

import { parseDiffHunks, type LineRange } from "./diff_hunk_parser.js";

export type { LineRange };

export interface PullRequestDiff {
  id: string;
  // Unified diff text (`git diff` or `diff -u`) of the PR against its base.
  diff: string;
}

export type ConflictKind = "textual" | "same_file";

export interface ConflictPair {
  // PR ids, with a < b.
  a: string;
  b: string;
  path: string;
  kind: ConflictKind;
  // Intersections of both PRs' base-line ranges; empty for "same_file" and
  // when both PRs replace the whole file.
  overlaps: LineRange[];
}

export interface MergeStep {
  id: string;
  // 0-based wave; PRs sharing a wave are pairwise conflict-free.
  wave: number;
  // Conflicting PRs merged in earlier waves, which this PR must be rebased onto.
  rebaseAfter: string[];
}

export interface BatchConflictPrediction {
  conflicts: ConflictPair[];
  // Merge order: by wave, then by id within a wave.
  plan: MergeStep[];
}

// Changed base-line ranges for one file; null means the whole file.
type FileRanges = LineRange[] | null;

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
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

// Collapses a PR's diff into one base-line range list per base path.
function indexDiff(diff: string): Map<string, FileRanges> {
  const files = new Map<string, FileRanges>();
  for (const file of parseDiffHunks(diff)) {
    const path = file.oldPath ?? file.path;
    const wholeFile = file.oldPath === null || file.deleted || file.hunks.length === 0;
    const ranges: FileRanges = wholeFile
      ? null
      : file.hunks.map(({ oldStart, oldLines }) => ({
          start: oldStart,
          end: oldLines === 0 ? oldStart : oldStart + oldLines - 1,
        }));
    const existing = files.get(path);
    files.set(path, existing === null || ranges === null ? null : mergeRanges([...(existing ?? []), ...ranges]));
  }
  return files;
}

// Sorted, merged intersections of two range lists (null = whole file).
function intersectRanges(a: FileRanges, b: FileRanges): LineRange[] {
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

// Groups PRs into waves greedily, most-conflicted first (ties broken by id),
// placing each into the earliest wave holding none of its conflicting peers.
function planMerges(ids: readonly string[], conflicts: readonly ConflictPair[]): MergeStep[] {
  const peers = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  for (const { a, b } of conflicts) {
    (peers.get(a) as Set<string>).add(b);
    (peers.get(b) as Set<string>).add(a);
  }

  const ordered = [...ids].sort(
    (x, y) => (peers.get(y) as Set<string>).size - (peers.get(x) as Set<string>).size || compareStrings(x, y),
  );
  const waves: string[][] = [];
  const waveOf = new Map<string, number>();
  for (const id of ordered) {
    const blockers = peers.get(id) as Set<string>;
    let wave = waves.findIndex((members) => members.every((member) => !blockers.has(member)));
    if (wave === -1) {
      wave = waves.length;
      waves.push([]);
    }
    waves[wave].push(id);
    waveOf.set(id, wave);
  }

  return waves.flatMap((members, wave) =>
    [...members].sort(compareStrings).map((id) => ({
      id,
      wave,
      rebaseAfter: [...(peers.get(id) as Set<string>)]
        .filter((peer) => (waveOf.get(peer) as number) < wave)
        .sort(compareStrings),
    })),
  );
}

// Finds every pairwise conflict in the batch and plans a conflict-free merge
// order. Throws on empty or duplicate PR ids and on malformed diffs.
export function predictBatchMergeConflicts(batches: readonly PullRequestDiff[]): BatchConflictPrediction {
  const indexed = new Map<string, Map<string, FileRanges>>();
  for (const pr of batches) {
    if (pr.id === "") throw new Error("Pull request id must not be empty");
    if (indexed.has(pr.id)) throw new Error(`Duplicate pull request id: ${pr.id}`);
    indexed.set(pr.id, indexDiff(pr.diff));
  }

  const ids = [...indexed.keys()].sort(compareStrings);
  const conflicts: ConflictPair[] = [];
  for (let i = 0; i < ids.length; i++) {
    const filesA = indexed.get(ids[i]) as Map<string, FileRanges>;
    for (let j = i + 1; j < ids.length; j++) {
      const filesB = indexed.get(ids[j]) as Map<string, FileRanges>;
      const shared = [...filesA.keys()].filter((path) => filesB.has(path)).sort(compareStrings);
      for (const path of shared) {
        const rangesA = filesA.get(path) as FileRanges;
        const rangesB = filesB.get(path) as FileRanges;
        const overlaps = intersectRanges(rangesA, rangesB);
        const textual = rangesA === null || rangesB === null || overlaps.length > 0;
        conflicts.push({ a: ids[i], b: ids[j], path, kind: textual ? "textual" : "same_file", overlaps });
      }
    }
  }

  return { conflicts, plan: planMerges(ids, conflicts) };
}
