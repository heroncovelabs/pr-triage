// Deterministic rebase and merge order planner for stacked pull requests.
//
// A stack is a set of pull requests where each one declares at most one
// parent: the pull request its branch was cut from. Pull requests without a
// parent sit directly on the trunk. Rebasing (and merging) has to happen
// bottom-up, so every pull request is planned after its parent.
//
// The plan is a topological order computed with Kahn's algorithm; among the
// pull requests that are ready at the same time, the smallest id (by UTF-16
// code units) goes first. The same stack therefore always yields the same
// plan, regardless of input order, and the input objects are never mutated.
//
// Zero runtime dependencies.

/** One pull request of the stack. */
export interface StackedPr {
  /** Unique identifier of the pull request (for example `"#42"` or a branch name). */
  id: string;
  /** Id of the pull request this one is stacked on; null or omitted when it targets the trunk. */
  parent?: string | null;
}

/** One step of the plan. */
export interface RebaseStep {
  /** 1-based position in the plan. */
  position: number;
  /** Pull request id. */
  id: string;
  /** Id of the pull request to rebase onto; null when the pull request rebases onto the trunk. */
  rebaseOnto: string | null;
  /** Distance from the trunk: 0 for pull requests without a parent. */
  depth: number;
}

/** Deterministic plan for a stack of pull requests. */
export interface StackedPrRebasePlan {
  /** Pull request ids in rebase and merge order (parents before children). */
  order: string[];
  /** One step per pull request, in plan order. */
  steps: RebaseStep[];
  /** Ids of the pull requests that target the trunk, sorted. */
  roots: string[];
  /** Ids of the pull requests no other pull request is stacked on, sorted. */
  leaves: string[];
  /** Number of pull requests in the longest chain; 0 for an empty stack. */
  height: number;
}

/** Self-describing wrapper around {@link planStackedPrRebaseOrder}. */
export interface StackedPrRebaseOrderPlannerTool {
  name: string;
  description: string;
  run(stack: readonly StackedPr[]): StackedPrRebasePlan;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeStack(stack: readonly StackedPr[]): Map<string, string | null> {
  if (!Array.isArray(stack)) {
    throw new TypeError("stack must be an array of pull requests");
  }
  const parents = new Map<string, string | null>();
  stack.forEach((pr, index) => {
    if (typeof pr !== "object" || pr === null || Array.isArray(pr)) {
      throw new TypeError(`stack[${index}] must be an object`);
    }
    if (typeof pr.id !== "string" || pr.id.length === 0) {
      throw new TypeError(`stack[${index}].id must be a non-empty string`);
    }
    if (parents.has(pr.id)) {
      throw new Error(`Duplicate pull request id: ${JSON.stringify(pr.id)}`);
    }
    const parent = pr.parent ?? null;
    if (parent !== null && (typeof parent !== "string" || parent.length === 0)) {
      throw new TypeError(`stack[${index}].parent must be a non-empty string or null`);
    }
    parents.set(pr.id, parent);
  });
  for (const [id, parent] of parents) {
    if (parent !== null && !parents.has(parent)) {
      throw new Error(
        `Pull request ${JSON.stringify(id)} declares unknown parent ${JSON.stringify(parent)}`,
      );
    }
  }
  return parents;
}

/**
 * Plans the bottom-up rebase and merge order for a stack of pull requests.
 *
 * Every pull request appears after its parent. Among pull requests that are
 * ready at the same time, ids are taken in ascending code-unit order, so the
 * result does not depend on the order of the input.
 *
 * @throws TypeError when the stack, a pull request, an id, or a parent is malformed.
 * @throws Error on duplicate ids, a parent that is not part of the stack, or a cycle.
 */
export function planStackedPrRebaseOrder(stack: readonly StackedPr[]): StackedPrRebasePlan {
  const parents = normalizeStack(stack);

  const children = new Map<string, string[]>();
  for (const id of parents.keys()) children.set(id, []);
  const ready: string[] = [];
  for (const [id, parent] of parents) {
    if (parent === null) ready.push(id);
    else (children.get(parent) as string[]).push(id);
  }

  const steps: RebaseStep[] = [];
  const depths = new Map<string, number>();
  while (ready.length > 0) {
    ready.sort(compareCodeUnits);
    const id = ready.shift() as string;
    const parent = parents.get(id) as string | null;
    const depth = parent === null ? 0 : (depths.get(parent) as number) + 1;
    depths.set(id, depth);
    steps.push({ position: steps.length + 1, id, rebaseOnto: parent, depth });
    ready.push(...(children.get(id) as string[]));
  }

  if (steps.length < parents.size) {
    // With a single parent per pull request, everything left unplanned sits
    // on or above a cycle; none of it can ever be rebased.
    const unplanned = [...parents.keys()].filter((id) => !depths.has(id)).sort(compareCodeUnits);
    throw new Error(`Dependency cycle among pull requests: ${unplanned.join(", ")}`);
  }

  const sortedIds = [...parents.keys()].sort(compareCodeUnits);
  return {
    order: steps.map((step) => step.id),
    steps,
    roots: sortedIds.filter((id) => parents.get(id) === null),
    leaves: sortedIds.filter((id) => (children.get(id) as string[]).length === 0),
    height: steps.reduce((max, step) => Math.max(max, step.depth + 1), 0),
  };
}

/** Builds a tool descriptor that plans stacked pull request rebase order. */
export function buildStackedPrRebaseOrderPlannerTool(): StackedPrRebaseOrderPlannerTool {
  return {
    name: "stacked_pr_rebase_order_planner",
    description:
      "Plans a deterministic bottom-up rebase and merge order for a stack of pull requests " +
      "from their declared parent dependencies.",
    run: planStackedPrRebaseOrder,
  };
}
