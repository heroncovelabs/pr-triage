// Dependency risk for open pull requests, from an injected graph of PRs and
// the PRs that block them.
//
// Zero runtime dependencies. Each open PR gets a risk level from its position
// in the blocker graph: PRs inside a blocker cycle are critical, PRs that can
// never land (blocked by a cycle, a closed PR or an unknown PR) or that sit at
// the end of a long chain are high, and PRs with any open blocker or many
// dependents are medium. Inputs are validated and outputs sorted numerically,
// so the same graph always produces the same report.

export type PullState = "open" | "merged" | "closed";
export type DependencyRiskLevel = "low" | "medium" | "high" | "critical";

export interface PullDependencies {
  /** PR number; must be a unique positive integer. */
  id: number;
  /** Defaults to `open`. Merged blockers are resolved; closed ones never land. */
  state?: PullState;
  /** Numbers of the PRs that must merge before this one. */
  blockedBy?: readonly number[];
}

export interface RiskFinding {
  kind: "cycle" | "missing-blocker" | "closed-blocker";
  /** For a cycle, its members; otherwise the blocked PR followed by the blocker. */
  prs: number[];
  detail: string;
}

export interface PrDependencyRisk {
  id: number;
  level: DependencyRiskLevel;
  /** Open blockers declared directly on this PR. */
  openBlockers: number[];
  /** Longest chain of open blockers below this PR; null when it sits in a cycle. */
  depth: number | null;
  /** Open PRs that transitively wait on this one. */
  dependents: number;
  reasons: string[];
}

export interface PrDependencyRiskReport {
  pulls: PrDependencyRisk[];
  findings: RiskFinding[];
}

/** Chain depth at or above which a PR is high risk. */
export const HIGH_RISK_DEPTH = 3;
/** Dependent count at or above which an otherwise unblocked PR is medium risk. */
export const MEDIUM_RISK_DEPENDENTS = 3;

const FINDING_ORDER: Record<RiskFinding["kind"], number> = { cycle: 0, "missing-blocker": 1, "closed-blocker": 2 };

function byNumber(a: number, b: number): number {
  return a - b;
}

function compareFindings(a: RiskFinding, b: RiskFinding): number {
  const kind = FINDING_ORDER[a.kind] - FINDING_ORDER[b.kind];
  if (kind !== 0) return kind;
  for (let i = 0; i < Math.min(a.prs.length, b.prs.length); i++) {
    if (a.prs[i] !== b.prs[i]) return a.prs[i] - b.prs[i];
  }
  return a.prs.length - b.prs.length;
}

function assertPrNumber(value: number, context: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid PR number ${context}: expected a positive integer, got ${value}`);
  }
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Validates the input and returns each PR's state and deduplicated, sorted blockers. */
function buildGraph(pulls: readonly PullDependencies[]): Map<number, { state: PullState; blockers: number[] }> {
  const graph = new Map<number, { state: PullState; blockers: number[] }>();
  for (const pull of pulls) {
    assertPrNumber(pull.id, "for pull");
    if (graph.has(pull.id)) throw new Error(`Duplicate PR #${pull.id}`);
    const blockers = [...new Set(pull.blockedBy ?? [])].sort(byNumber);
    for (const blocker of blockers) assertPrNumber(blocker, `in blockers of #${pull.id}`);
    graph.set(pull.id, { state: pull.state ?? "open", blockers });
  }
  return graph;
}

/** Strongly connected components (Tarjan) of the open-PR blocker graph that form cycles. */
function findCycles(openIds: readonly number[], openBlockersOf: Map<number, number[]>): number[][] {
  const index = new Map<number, number>();
  const lowLink = new Map<number, number>();
  const stack: number[] = [];
  const onStack = new Set<number>();
  const cycles: number[][] = [];

  const visit = (id: number): void => {
    index.set(id, index.size);
    lowLink.set(id, index.get(id)!);
    stack.push(id);
    onStack.add(id);
    for (const next of openBlockersOf.get(id)!) {
      if (!index.has(next)) {
        visit(next);
        lowLink.set(id, Math.min(lowLink.get(id)!, lowLink.get(next)!));
      } else if (onStack.has(next)) {
        lowLink.set(id, Math.min(lowLink.get(id)!, index.get(next)!));
      }
    }
    if (lowLink.get(id) !== index.get(id)) return;
    const component: number[] = [];
    let member: number;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== id);
    const selfBlocked = openBlockersOf.get(id)!.includes(id);
    if (component.length > 1 || selfBlocked) cycles.push(component.sort(byNumber));
  };

  for (const id of openIds) if (!index.has(id)) visit(id);
  return cycles;
}

/** Scores dependency risk for every open PR and reports cycles and unlandable blockers. */
export function scorePrDependencyRisk(pulls: readonly PullDependencies[]): PrDependencyRiskReport {
  const graph = buildGraph(pulls);
  const openIds = [...graph.keys()].filter((id) => graph.get(id)!.state === "open").sort(byNumber);
  const findings: RiskFinding[] = [];

  const openBlockersOf = new Map<number, number[]>();
  const directlyStuck = new Set<number>();
  for (const id of openIds) {
    const open: number[] = [];
    for (const blocker of graph.get(id)!.blockers) {
      const state = graph.get(blocker)?.state;
      if (state === "open") open.push(blocker);
      else if (state === undefined) {
        directlyStuck.add(id);
        findings.push({ kind: "missing-blocker", prs: [id, blocker], detail: `#${id} is blocked by unknown PR #${blocker}` });
      } else if (state === "closed") {
        directlyStuck.add(id);
        findings.push({ kind: "closed-blocker", prs: [id, blocker], detail: `#${id} is blocked by closed PR #${blocker}` });
      }
    }
    openBlockersOf.set(id, open);
  }

  const inCycle = new Set<number>();
  for (const cycle of findCycles(openIds, openBlockersOf)) {
    cycle.forEach((id) => inCycle.add(id));
    findings.push({ kind: "cycle", prs: cycle, detail: `Blocker cycle: ${cycle.map((id) => `#${id}`).join(" -> ")}` });
  }

  // Outside cycles the open-blocker graph is acyclic, so memoised recursion terminates.
  const depthOf = new Map<number, number>();
  const stuck = new Set<number>(directlyStuck);
  const resolve = (id: number): number => {
    const known = depthOf.get(id);
    if (known !== undefined) return known;
    let depth = 0;
    for (const blocker of openBlockersOf.get(id)!) {
      if (inCycle.has(blocker)) {
        stuck.add(id);
        depth = Math.max(depth, 1);
        continue;
      }
      depth = Math.max(depth, resolve(blocker) + 1);
      if (stuck.has(blocker)) stuck.add(id);
    }
    depthOf.set(id, depth);
    return depth;
  };
  for (const id of openIds) if (!inCycle.has(id)) resolve(id);

  const dependentsOf = new Map<number, number[]>(openIds.map((id) => [id, []]));
  for (const id of openIds) for (const blocker of openBlockersOf.get(id)!) dependentsOf.get(blocker)!.push(id);
  const countDependents = (id: number): number => {
    const seen = new Set<number>();
    const queue = [...dependentsOf.get(id)!];
    while (queue.length > 0) {
      const next = queue.pop()!;
      if (next === id || seen.has(next)) continue;
      seen.add(next);
      queue.push(...dependentsOf.get(next)!);
    }
    return seen.size;
  };

  const results = openIds.map((id): PrDependencyRisk => {
    const openBlockers = openBlockersOf.get(id)!;
    const depth = inCycle.has(id) ? null : depthOf.get(id)!;
    const dependents = countDependents(id);
    const reasons: string[] = [];
    if (inCycle.has(id)) reasons.push("part of a blocker cycle");
    if (directlyStuck.has(id)) reasons.push("blocked by a closed or unknown PR");
    if (!inCycle.has(id) && !directlyStuck.has(id) && stuck.has(id)) reasons.push("waits on a PR that cannot land");
    if (depth !== null && depth > 0) reasons.push(`blocker chain depth ${depth}`);
    if (dependents > 0) reasons.push(`blocks ${plural(dependents, "open PR")}`);

    let level: DependencyRiskLevel = "low";
    if (inCycle.has(id)) level = "critical";
    else if (stuck.has(id) || (depth ?? 0) >= HIGH_RISK_DEPTH) level = "high";
    else if ((depth ?? 0) > 0 || dependents >= MEDIUM_RISK_DEPENDENTS) level = "medium";

    return { id, level, openBlockers, depth, dependents, reasons };
  });

  return { pulls: results, findings: findings.sort(compareFindings) };
}
