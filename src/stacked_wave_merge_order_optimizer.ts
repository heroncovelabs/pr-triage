// Orders parallel agent PRs that were stacked into waves. PRs merge wave by
// wave (ascending), and by id within a wave. Two PRs in the same wave that
// touch a common file conflict, which blocks automatic merging; PRs in
// different waves never conflict because the later wave rebases onto the
// earlier one. The module has zero runtime dependencies and its output does
// not depend on input order.

export interface WavePr {
  id: string;
  // Non-negative integer; lower waves merge first.
  wave: number;
  files: string[];
}

export interface MergePlan {
  // PR ids by ascending wave, then ascending id.
  ordered: string[];
  // Pairs [a, b] with a < b sharing a file within one wave, sorted by a then b
  // across all waves.
  conflicts: Array<[string, string]>;
  // True only when there are no conflicts.
  canAutoMerge: boolean;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Builds the merge plan. Throws on empty or duplicate ids and on waves that
// are not non-negative integers. The input is never mutated.
export function orderMerges(prs: readonly WavePr[]): MergePlan {
  const seen = new Set<string>();
  for (const pr of prs) {
    if (pr.id === "") throw new Error("Pull request id must not be empty");
    if (seen.has(pr.id)) throw new Error(`Duplicate pull request id: ${pr.id}`);
    if (!Number.isInteger(pr.wave) || pr.wave < 0) {
      throw new Error(`Invalid wave for ${pr.id}: ${pr.wave}`);
    }
    seen.add(pr.id);
  }

  const sorted = [...prs].sort((x, y) => x.wave - y.wave || compareStrings(x.id, y.id));

  const conflicts: Array<[string, string]> = [];
  for (let i = 0; i < sorted.length; i++) {
    const files = new Set(sorted[i].files);
    for (let j = i + 1; j < sorted.length && sorted[j].wave === sorted[i].wave; j++) {
      if (sorted[j].files.some((file) => files.has(file))) {
        conflicts.push([sorted[i].id, sorted[j].id]);
      }
    }
  }
  conflicts.sort(([a1, b1], [a2, b2]) => compareStrings(a1, a2) || compareStrings(b1, b2));

  return {
    ordered: sorted.map((pr) => pr.id),
    conflicts,
    canAutoMerge: conflicts.length === 0,
  };
}
