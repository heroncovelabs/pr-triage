// Deterministic topological merge planner for pending pull-request tasks.
//
// Tasks declare the files they touch, explicit task dependencies, and path
// dependencies: paths that must already be merged by whichever pending tasks
// touch them. The planner orders tasks topologically into waves, reports
// dependency cycles (and everything downstream of them) as blocked, and flags
// tasks that were ready but had to wait for a later wave because they share
// files with a task merging earlier. The module has zero runtime dependencies
// and the same set of tasks always produces the same plan, regardless of
// input order.

export interface TopologyTask {
  id: string;
  // Repository-relative paths the pull request touches.
  paths: readonly string[];
  // Ids of tasks that must merge before this one.
  dependsOn?: readonly string[];
  // Files or directories (trailing "/") that must merge before this one; any
  // other pending task touching them becomes a dependency.
  requiresPaths?: readonly string[];
}

export type BlockedReason = "cycle" | "missing_dependency" | "blocked_dependency";

export interface BlockedTask {
  id: string;
  reason: BlockedReason;
  // The offending dependency ids, sorted.
  dependencies: string[];
}

export interface SerializedTask {
  id: string;
  // Earlier-wave tasks it was held back behind because of shared files.
  after: string[];
  sharedFiles: string[];
}

export interface UnresolvedPaths {
  id: string;
  // Required paths no other pending task touches; assumed already merged.
  paths: string[];
}

export interface MergeTopologyPlan {
  order: string[];
  waves: string[][];
  serialized: SerializedTask[];
  cycles: string[][];
  blocked: BlockedTask[];
  unresolvedPaths: UnresolvedPaths[];
}

export interface MergeTopologyPlannerOptions {
  // Maximum number of tasks per wave; unlimited when omitted.
  maxWaveSize?: number;
}

export interface MergeTopologyPlanner {
  plan(tasks: readonly TopologyTask[]): MergeTopologyPlan;
}

interface Node {
  id: string;
  paths: Set<string>;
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

function normalizePaths(paths: readonly string[]): Set<string> {
  return new Set(paths.map(normalizePath).filter((path) => path !== ""));
}

function satisfies(touched: string, required: string): boolean {
  if (required.endsWith("/")) return touched.startsWith(required);
  return touched === required || touched.startsWith(`${required}/`);
}

function sharedPaths(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  return [...a].filter((path) => b.has(path)).sort(compareStrings);
}

// Builds dependency nodes, resolving required paths to the tasks touching them.
function buildNodes(tasks: readonly TopologyTask[]): {
  nodes: Map<string, Node>;
  unresolvedPaths: UnresolvedPaths[];
} {
  const touched = new Map<string, Set<string>>();
  for (const task of tasks) {
    if (touched.has(task.id)) throw new Error(`duplicate task id: ${task.id}`);
    touched.set(task.id, normalizePaths(task.paths));
  }

  const nodes = new Map<string, Node>();
  const unresolvedPaths: UnresolvedPaths[] = [];
  for (const task of tasks) {
    const deps = new Set(task.dependsOn ?? []);
    const unresolved: string[] = [];
    for (const required of normalizePaths(task.requiresPaths ?? [])) {
      const providers = [...touched]
        .filter(([id, paths]) => id !== task.id && [...paths].some((path) => satisfies(path, required)))
        .map(([id]) => id);
      if (providers.length === 0) unresolved.push(required);
      providers.forEach((id) => deps.add(id));
    }
    if (unresolved.length > 0) {
      unresolvedPaths.push({ id: task.id, paths: uniqueSorted(unresolved) });
    }
    nodes.set(task.id, { id: task.id, paths: touched.get(task.id) as Set<string>, deps: uniqueSorted(deps) });
  }

  unresolvedPaths.sort((a, b) => compareStrings(a.id, b.id));
  return { nodes, unresolvedPaths };
}

// Strongly connected components that form cycles (size > 1 or a self-loop),
// each sorted, ordered by their smallest id. Uses Tarjan's algorithm.
function findCycles(nodes: ReadonlyMap<string, Node>): string[][] {
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  const visit = (id: string): void => {
    index.set(id, index.size);
    lowlink.set(id, index.get(id) as number);
    stack.push(id);
    onStack.add(id);
    for (const dep of (nodes.get(id) as Node).deps) {
      if (!nodes.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        lowlink.set(id, Math.min(lowlink.get(id) as number, lowlink.get(dep) as number));
      } else if (onStack.has(dep)) {
        lowlink.set(id, Math.min(lowlink.get(id) as number, index.get(dep) as number));
      }
    }
    if (lowlink.get(id) !== index.get(id)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop() as string;
      onStack.delete(member);
      component.push(member);
    } while (member !== id);
    if (component.length > 1 || (nodes.get(id) as Node).deps.includes(id)) {
      cycles.push(component.sort(compareStrings));
    }
  };

  for (const id of uniqueSorted(nodes.keys())) {
    if (!index.has(id)) visit(id);
  }
  return cycles.sort((a, b) => compareStrings(a[0], b[0]));
}

// Removes tasks that can never merge: cycle members, tasks with unknown
// dependencies, and anything downstream of those.
function blockUnmergeable(nodes: Map<string, Node>, cycles: readonly string[][]): BlockedTask[] {
  const known = new Set(nodes.keys());
  const blocked: BlockedTask[] = [];

  for (const cycle of cycles) {
    for (const id of cycle) {
      const deps = (nodes.get(id) as Node).deps.filter((dep) => cycle.includes(dep));
      blocked.push({ id, reason: "cycle", dependencies: deps });
    }
    cycle.forEach((id) => nodes.delete(id));
  }
  for (const node of [...nodes.values()]) {
    const missing = node.deps.filter((dep) => !known.has(dep));
    if (missing.length > 0) {
      blocked.push({ id: node.id, reason: "missing_dependency", dependencies: missing });
      nodes.delete(node.id);
    }
  }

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

  return blocked.sort((a, b) => compareStrings(a.id, b.id));
}

export function buildMergeTopologyPlanner(options: MergeTopologyPlannerOptions = {}): MergeTopologyPlanner {
  const maxWaveSize = options.maxWaveSize ?? Number.POSITIVE_INFINITY;
  if (!(maxWaveSize >= 1) || (Number.isFinite(maxWaveSize) && !Number.isInteger(maxWaveSize))) {
    throw new RangeError(`maxWaveSize must be a positive integer, got ${options.maxWaveSize}`);
  }

  // Each round takes the tasks whose dependencies are merged, in id order, and
  // packs them into a wave unless they share a file with a task already in it
  // or the wave is full. Tasks held back by shared files are flagged.
  const plan = (tasks: readonly TopologyTask[]): MergeTopologyPlan => {
    const { nodes, unresolvedPaths } = buildNodes(tasks);
    const cycles = findCycles(nodes);
    const blocked = blockUnmergeable(nodes, cycles);

    const pending = new Set(nodes.keys());
    const merged = new Set<string>();
    const waves: string[][] = [];
    const held = new Map<string, { after: Set<string>; sharedFiles: Set<string> }>();

    while (pending.size > 0) {
      const ready = uniqueSorted(pending)
        .map((id) => nodes.get(id) as Node)
        .filter((node) => node.deps.every((dep) => merged.has(dep)));

      const wave: Node[] = [];
      for (const node of ready) {
        if (wave.length >= maxWaveSize) break;
        const conflicting = wave.filter((other) => sharedPaths(node.paths, other.paths).length > 0);
        if (conflicting.length === 0) {
          wave.push(node);
          continue;
        }
        const entry = held.get(node.id) ?? { after: new Set<string>(), sharedFiles: new Set<string>() };
        for (const other of conflicting) {
          entry.after.add(other.id);
          sharedPaths(node.paths, other.paths).forEach((path) => entry.sharedFiles.add(path));
        }
        held.set(node.id, entry);
      }

      for (const node of wave) {
        pending.delete(node.id);
        merged.add(node.id);
      }
      waves.push(wave.map((node) => node.id));
    }

    const serialized = uniqueSorted(held.keys()).map((id) => {
      const entry = held.get(id) as { after: Set<string>; sharedFiles: Set<string> };
      return { id, after: uniqueSorted(entry.after), sharedFiles: uniqueSorted(entry.sharedFiles) };
    });

    return { order: waves.flat(), waves, serialized, cycles, blocked, unresolvedPaths };
  };

  return { plan };
}

export function planMergeTopology(tasks: readonly TopologyTask[]): MergeTopologyPlan {
  return buildMergeTopologyPlanner().plan(tasks);
}
