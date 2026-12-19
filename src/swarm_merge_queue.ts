// Deterministic "jigsaw" merge-queue scheduler for parallel agent branches.
//
// Accepted branches are grouped into batches: every branch in a batch has all
// of its dependencies merged in earlier batches, and no two branches in the
// same batch touch the same file, so a batch can merge without conflicts
// between its members. The module has zero runtime dependencies and the same
// set of branches always produces the same plan, regardless of input order.

export interface MergeCandidate {
  id: string;
  // Repository-relative paths the branch touches.
  files: readonly string[];
  // Ids of branches that must merge before this one.
  dependsOn?: readonly string[];
}

export interface QueueEntry {
  id: string;
  position: number;
  batch: number;
  // Earlier-queued branches touching the same files; these force a rebase.
  conflictsWith: string[];
  sharedFiles: string[];
}

export type BlockedReason = "duplicate_id" | "missing_dependency" | "cycle" | "blocked_dependency";

export interface BlockedEntry {
  id: string;
  reason: BlockedReason;
  // The offending dependency ids (empty for duplicates).
  dependencies: string[];
}

export interface MergeQueuePlan {
  order: QueueEntry[];
  batches: string[][];
  blocked: BlockedEntry[];
}

interface Node {
  id: string;
  files: Set<string>;
  deps: string[];
}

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

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

// Files touched by both sets, sorted.
export function sharedFiles(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  return [...a].filter((file) => b.has(file)).sort(compareStrings);
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const file of a) {
    if (b.has(file)) return true;
  }
  return false;
}

function canReach(from: string, target: string, nodes: ReadonlyMap<string, Node>): boolean {
  const seen = new Set<string>();
  const stack = [...(nodes.get(from)?.deps ?? [])];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(nodes.get(id)?.deps ?? []));
  }
  return false;
}

// Splits candidates into schedulable nodes and branches blocked by duplicate
// ids, unknown dependencies, dependency cycles, or a blocked dependency.
function partition(candidates: readonly MergeCandidate[]): {
  nodes: Map<string, Node>;
  blocked: BlockedEntry[];
} {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
  }

  const blocked: BlockedEntry[] = [];
  const nodes = new Map<string, Node>();
  for (const id of uniqueSorted(counts.keys())) {
    if ((counts.get(id) ?? 0) > 1) {
      blocked.push({ id, reason: "duplicate_id", dependencies: [] });
    }
  }
  for (const candidate of candidates) {
    if ((counts.get(candidate.id) ?? 0) > 1) continue;
    nodes.set(candidate.id, {
      id: candidate.id,
      files: new Set(candidate.files.map(normalizePath).filter((path) => path !== "")),
      deps: uniqueSorted(candidate.dependsOn ?? []),
    });
  }

  for (const node of [...nodes.values()]) {
    const missing = node.deps.filter((dep) => !counts.has(dep));
    const duplicated = node.deps.filter((dep) => (counts.get(dep) ?? 0) > 1);
    if (missing.length > 0) {
      blocked.push({ id: node.id, reason: "missing_dependency", dependencies: missing });
      nodes.delete(node.id);
    } else if (duplicated.length > 0) {
      blocked.push({ id: node.id, reason: "blocked_dependency", dependencies: duplicated });
      nodes.delete(node.id);
    }
  }

  const cyclic = [...nodes.keys()].filter((id) => canReach(id, id, nodes));
  for (const id of cyclic) {
    const deps = (nodes.get(id) as Node).deps.filter((dep) => cyclic.includes(dep));
    blocked.push({ id, reason: "cycle", dependencies: deps });
  }
  cyclic.forEach((id) => nodes.delete(id));

  // Anything downstream of a blocked branch can never merge either.
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of [...nodes.values()]) {
      const unmet = node.deps.filter((dep) => !nodes.has(dep));
      if (unmet.length > 0) {
        blocked.push({ id: node.id, reason: "blocked_dependency", dependencies: unmet });
        nodes.delete(node.id);
        changed = true;
      }
    }
  }

  blocked.sort((a, b) => compareStrings(a.id, b.id));
  return { nodes, blocked };
}

// Builds the merge plan. Each round takes the branches whose dependencies are
// already merged and greedily packs the file-disjoint ones into a batch,
// preferring branches that overlap the fewest still-pending branches, then
// branches touching fewer files, then the lexicographically smallest id.
// Branches that do not fit wait for a later batch.
export function planMergeQueue(candidates: readonly MergeCandidate[]): MergeQueuePlan {
  const { nodes, blocked } = partition(candidates);
  const pending = new Set(nodes.keys());
  const merged = new Set<string>();
  const batches: string[][] = [];
  const order: QueueEntry[] = [];

  while (pending.size > 0) {
    const pendingNodes = [...pending].map((id) => nodes.get(id) as Node);
    const degree = (node: Node): number =>
      pendingNodes.filter((other) => other !== node && overlaps(node.files, other.files)).length;
    const ready = pendingNodes
      .filter((node) => node.deps.every((dep) => merged.has(dep)))
      .map((node) => ({ node, degree: degree(node) }))
      .sort(
        (a, b) =>
          a.degree - b.degree ||
          a.node.files.size - b.node.files.size ||
          compareStrings(a.node.id, b.node.id),
      );

    const batchFiles = new Set<string>();
    const batch: Node[] = [];
    for (const { node } of ready) {
      if (overlaps(node.files, batchFiles)) continue;
      batch.push(node);
      node.files.forEach((file) => batchFiles.add(file));
    }

    for (const node of batch) {
      const earlier = order.map((entry) => nodes.get(entry.id) as Node);
      const conflicting = earlier.filter((other) => overlaps(node.files, other.files));
      order.push({
        id: node.id,
        position: order.length,
        batch: batches.length,
        conflictsWith: conflicting.map((other) => other.id).sort(compareStrings),
        sharedFiles: uniqueSorted(conflicting.flatMap((other) => sharedFiles(node.files, other.files))),
      });
    }
    for (const node of batch) {
      pending.delete(node.id);
      merged.add(node.id);
    }
    batches.push(batch.map((node) => node.id));
  }

  return { order, batches, blocked };
}
