// Deterministic rebase-order planner for stacked pull requests.
//
// A stack of pull requests forms a dependency graph: a pull request whose base
// branch is another pull request's head branch has to be rebased after that
// pull request, and explicit `dependsOn` edges add further ordering
// constraints. The planner groups the pull requests into ordered batches:
// every pull request in a batch only depends on pull requests in earlier
// batches, so the members of one batch can be rebased in parallel. Batches are
// sorted by id and optionally capped in size.
//
// When the graph contains a cycle no order exists; the plan then reports every
// cycle (strongly connected component) and the pull requests blocked by it
// instead of batches. The inputs are never mutated and the same input always
// produces the same plan.
//
// Zero runtime dependencies.

/** One pull request of the stack. */
export interface StackPullRequest {
  /** Unique identifier of the pull request (for example its number). */
  id: string;
  /** Branch the pull request targets (for example `main` or a parent PR's head). */
  baseBranch: string;
  /** Branch the pull request's changes live on; unique within the stack. */
  headBranch: string;
  /** Ids of other pull requests that must be rebased before this one. */
  dependsOn?: readonly string[];
}

/** One rebase operation of the plan. */
export interface RebaseStep {
  /** Pull request id. */
  id: string;
  /** Branch to rebase. */
  headBranch: string;
  /** Branch to rebase onto (the pull request's base branch). */
  onto: string;
  /** Ids of every pull request this one waits for, sorted. */
  dependsOn: string[];
}

/** Deterministic rebase plan for one stack. */
export interface StackRebasePlan {
  /** `"ok"` when an order exists, `"cycle"` when the dependency graph has a cycle. */
  status: "ok" | "cycle";
  /** Ordered batches of rebase steps, each sorted by id; empty on a cycle. */
  batches: RebaseStep[][];
  /** Every pull request id in rebase order (the batches flattened); empty on a cycle. */
  order: string[];
  /** Ids of pull requests that depend on nothing else in the stack, sorted. */
  roots: string[];
  /** Each cycle's member ids, sorted; cycles are sorted by their first id. Empty when ok. */
  cycles: string[][];
  /** Ids that cannot be ordered (cycle members and everything depending on them), sorted. */
  blocked: string[];
}

/** Options for {@link planStackRebaseOrder}. */
export interface StackRebaseOptions {
  /** Maximum number of steps per batch; a larger level is split in id order. Defaults to unlimited. */
  maxBatchSize?: number;
}

interface Node {
  pr: StackPullRequest;
  dependsOn: string[];
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function requireNonEmptyString(name: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function normalizeMaxBatchSize(value: number | undefined): number {
  if (value === undefined) return Number.POSITIVE_INFINITY;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`maxBatchSize must be a positive integer, got ${String(value)}`);
  }
  return value;
}

// Builds id -> node with the full, sorted, de-duplicated dependency list of
// every pull request (base-branch parent plus explicit dependsOn edges).
function buildGraph(pullRequests: readonly StackPullRequest[]): Map<string, Node> {
  if (!Array.isArray(pullRequests)) {
    throw new TypeError("pullRequests must be an array");
  }
  const byHead = new Map<string, string>();
  const ids = new Set<string>();
  pullRequests.forEach((pr, index) => {
    if (typeof pr !== "object" || pr === null || Array.isArray(pr)) {
      throw new TypeError(`pullRequests[${index}] must be an object`);
    }
    const id = requireNonEmptyString(`pullRequests[${index}].id`, pr.id);
    requireNonEmptyString(`pullRequests[${index}].baseBranch`, pr.baseBranch);
    const head = requireNonEmptyString(`pullRequests[${index}].headBranch`, pr.headBranch);
    if (pr.dependsOn !== undefined && !Array.isArray(pr.dependsOn)) {
      throw new TypeError(`pullRequests[${index}].dependsOn must be an array`);
    }
    if (ids.has(id)) {
      throw new Error(`Duplicate pull request id: ${JSON.stringify(id)}`);
    }
    if (byHead.has(head)) {
      throw new Error(`Duplicate head branch: ${JSON.stringify(head)}`);
    }
    ids.add(id);
    byHead.set(head, id);
  });

  const graph = new Map<string, Node>();
  pullRequests.forEach((pr, index) => {
    const deps = new Set<string>();
    const parent = byHead.get(pr.baseBranch);
    if (parent !== undefined) deps.add(parent);
    (pr.dependsOn ?? []).forEach((dep: string, depIndex: number) => {
      requireNonEmptyString(`pullRequests[${index}].dependsOn[${depIndex}]`, dep);
      if (!ids.has(dep)) {
        throw new Error(
          `Pull request ${JSON.stringify(pr.id)} depends on unknown pull request ${JSON.stringify(dep)}`,
        );
      }
      deps.add(dep);
    });
    graph.set(pr.id, { pr, dependsOn: [...deps].sort(compareCodeUnits) });
  });
  return graph;
}

// Tarjan's strongly connected components over the unplanned nodes, visited in
// id order. Only components with more than one member or a self-dependency
// are cycles.
function findCycles(graph: Map<string, Node>, remaining: Set<string>): string[][] {
  const index = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;

  const visit = (id: string): void => {
    index.set(id, counter);
    lowLink.set(id, counter);
    counter += 1;
    stack.push(id);
    onStack.add(id);
    for (const dep of graph.get(id)!.dependsOn) {
      if (!remaining.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        lowLink.set(id, Math.min(lowLink.get(id)!, lowLink.get(dep)!));
      } else if (onStack.has(dep)) {
        lowLink.set(id, Math.min(lowLink.get(id)!, index.get(dep)!));
      }
    }
    if (lowLink.get(id) !== index.get(id)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== id);
    if (component.length > 1 || graph.get(id)!.dependsOn.includes(id)) {
      cycles.push(component.sort(compareCodeUnits));
    }
  };

  for (const id of [...remaining].sort(compareCodeUnits)) {
    if (!index.has(id)) visit(id);
  }
  return cycles.sort((a, b) => compareCodeUnits(a[0], b[0]));
}

/**
 * Plans the order in which a stack of pull requests has to be rebased.
 *
 * A pull request depends on the pull request whose head branch is its base
 * branch, and on every id listed in its `dependsOn`. Pull requests are grouped
 * into batches by dependency depth (Kahn's algorithm, one level at a time);
 * each batch is sorted by id and split into chunks of at most
 * `options.maxBatchSize` steps.
 *
 * @throws TypeError when the input or a field is missing or malformed.
 * @throws RangeError when `maxBatchSize` is not a positive integer.
 * @throws Error on duplicate ids, duplicate head branches, or unknown `dependsOn` ids.
 */
export function planStackRebaseOrder(
  pullRequests: readonly StackPullRequest[],
  options: StackRebaseOptions = {},
): StackRebasePlan {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError("options must be an object");
  }
  const maxBatchSize = normalizeMaxBatchSize(options.maxBatchSize);
  const graph = buildGraph(pullRequests);

  const pending = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [id, node] of graph) {
    pending.set(id, node.dependsOn.length);
    for (const dep of node.dependsOn) {
      const list = dependents.get(dep) ?? [];
      list.push(id);
      dependents.set(dep, list);
    }
  }

  const roots = [...graph.keys()].filter((id) => pending.get(id) === 0).sort(compareCodeUnits);
  const batches: RebaseStep[][] = [];
  const order: string[] = [];
  let level = roots;
  while (level.length > 0) {
    const steps = level.map((id): RebaseStep => {
      const { pr, dependsOn } = graph.get(id)!;
      return { id, headBranch: pr.headBranch, onto: pr.baseBranch, dependsOn: [...dependsOn] };
    });
    for (let start = 0; start < steps.length; start += maxBatchSize) {
      batches.push(steps.slice(start, start + maxBatchSize));
    }
    order.push(...level);
    const next: string[] = [];
    for (const id of level) {
      for (const dependent of dependents.get(id) ?? []) {
        const left = pending.get(dependent)! - 1;
        pending.set(dependent, left);
        if (left === 0) next.push(dependent);
      }
    }
    level = next.sort(compareCodeUnits);
  }

  if (order.length === graph.size) {
    return { status: "ok", batches, order, roots, cycles: [], blocked: [] };
  }

  const planned = new Set(order);
  const remaining = new Set([...graph.keys()].filter((id) => !planned.has(id)));
  return {
    status: "cycle",
    batches: [],
    order: [],
    roots,
    cycles: findCycles(graph, remaining),
    blocked: [...remaining].sort(compareCodeUnits),
  };
}
