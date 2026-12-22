// Dependency graph for the task items of a Swarm wave.
//
// Every item names the ids it depends on (`depends_on`); an item can only run
// once all of its dependencies have run. The graph built from those edges
// reports:
//   - "cycles": every strongly connected component that contains a cycle
//     (including a self-dependency), so the offending items can be named;
//   - "waves": depth layers, where layer 0 holds the items with no
//     dependencies and an item sits one layer below its deepest dependency;
//   - "order": a topological order, the layers concatenated;
//   - "blocked": items that can never run because they sit on a cycle or
//     depend (transitively) on one.
// Dependencies on ids that are not in the input are reported in
// "missingDependencies" and otherwise ignored.
//
// Every list is sorted, so the output does not depend on input order. The
// module has zero runtime dependencies and never mutates its input.

export interface WaveDependencyNode {
  id: string;
  // Ids of the items that must run before this one.
  depends_on?: readonly string[];
}

export interface WaveDependencyEdge {
  // The item that must run first.
  dependency: string;
  // The item that waits for it.
  dependent: string;
}

export interface MissingDependency {
  id: string;
  // Unknown dependency id named by `id`.
  dependsOn: string;
}

export interface WaveDependencyGraph {
  // All item ids, sorted.
  nodes: string[];
  // Known dependency edges, de-duplicated and sorted by (dependent, dependency).
  edges: WaveDependencyEdge[];
  // Item id -> sorted ids of its known dependencies.
  dependencies: Record<string, string[]>;
  // Item id -> sorted ids of the items that depend on it.
  dependents: Record<string, string[]>;
  // Dependencies on unknown ids, sorted by (id, dependsOn).
  missingDependencies: MissingDependency[];
  // Each cyclic strongly connected component, ids sorted; components sorted
  // by their first id.
  cycles: string[][];
  hasCycle: boolean;
  // Depth layers of the runnable items, each layer sorted.
  waves: string[][];
  // Topological order of the runnable items: `waves` flattened.
  order: string[];
  // Items that cannot run because of a cycle, sorted.
  blocked: string[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Tarjan's algorithm, keeping only components that actually contain a cycle.
function findCycles(ids: readonly string[], dependencies: ReadonlyMap<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;

  const visit = (id: string): void => {
    index.set(id, counter);
    lowLink.set(id, counter);
    counter++;
    stack.push(id);
    onStack.add(id);

    for (const dep of dependencies.get(id) as string[]) {
      if (!index.has(dep)) {
        visit(dep);
        lowLink.set(id, Math.min(lowLink.get(id) as number, lowLink.get(dep) as number));
      } else if (onStack.has(dep)) {
        lowLink.set(id, Math.min(lowLink.get(id) as number, index.get(dep) as number));
      }
    }

    if (lowLink.get(id) !== index.get(id)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop() as string;
      onStack.delete(member);
      component.push(member);
    } while (member !== id);

    const selfLoop = (dependencies.get(id) as string[]).includes(id);
    if (component.length > 1 || selfLoop) cycles.push(component.sort(compareStrings));
  };

  for (const id of ids) {
    if (!index.has(id)) visit(id);
  }
  return cycles.sort((a, b) => compareStrings(a[0], b[0]));
}

// Builds the dependency graph for a wave. Throws on blank or duplicate ids.
export function buildWaveDependencyGraph(nodes: readonly WaveDependencyNode[]): WaveDependencyGraph {
  const known = new Set<string>();
  for (const node of nodes) {
    if (node.id.trim() === "") throw new Error("Empty node id");
    if (known.has(node.id)) throw new Error(`Duplicate node id: ${node.id}`);
    known.add(node.id);
  }

  const ids = [...known].sort(compareStrings);
  const dependencies = new Map<string, string[]>(ids.map((id) => [id, []]));
  const dependents = new Map<string, string[]>(ids.map((id) => [id, []]));
  const missingDependencies: MissingDependency[] = [];

  for (const node of nodes) {
    const deps = [...new Set(node.depends_on ?? [])].sort(compareStrings);
    for (const dep of deps) {
      if (known.has(dep)) {
        (dependencies.get(node.id) as string[]).push(dep);
        (dependents.get(dep) as string[]).push(node.id);
      } else {
        missingDependencies.push({ id: node.id, dependsOn: dep });
      }
    }
  }
  for (const list of dependents.values()) list.sort(compareStrings);
  missingDependencies.sort(
    (a, b) => compareStrings(a.id, b.id) || compareStrings(a.dependsOn, b.dependsOn),
  );

  const edges: WaveDependencyEdge[] = [];
  for (const id of ids) {
    for (const dep of dependencies.get(id) as string[]) {
      edges.push({ dependency: dep, dependent: id });
    }
  }

  // Kahn's algorithm, one layer at a time: an item joins the layer after the
  // one in which its last dependency was released.
  const remaining = new Map<string, number>(
    ids.map((id) => [id, (dependencies.get(id) as string[]).length]),
  );
  const waves: string[][] = [];
  let layer = ids.filter((id) => remaining.get(id) === 0);
  while (layer.length > 0) {
    waves.push(layer);
    const next: string[] = [];
    for (const id of layer) {
      for (const dependent of dependents.get(id) as string[]) {
        const count = (remaining.get(dependent) as number) - 1;
        remaining.set(dependent, count);
        if (count === 0) next.push(dependent);
      }
    }
    layer = next.sort(compareStrings);
  }

  const order = waves.flat();
  const placed = new Set(order);
  const cycles = findCycles(ids, dependencies);

  return {
    nodes: ids,
    edges,
    dependencies: Object.fromEntries(dependencies),
    dependents: Object.fromEntries(dependents),
    missingDependencies,
    cycles,
    hasCycle: cycles.length > 0,
    waves,
    order,
    blocked: ids.filter((id) => !placed.has(id)),
  };
}
