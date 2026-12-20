// Deterministic assignment of queued review requests to reviewer capacity slots.
//
// The queue is injected by the caller and processed strictly in its given
// order. Each request goes to an eligible reviewer (anyone except the request's
// author) with a free capacity slot, chosen by, in order:
//   1. the lowest current load (existing load plus requests assigned so far),
//   2. the most free slots remaining,
//   3. the lexicographically smallest reviewer id.
// Requests that cannot be placed are reported as overload warnings, as are
// reviewers whose existing load already exceeds their capacity.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export interface ReviewRequest {
  id: string;
  /** Author of the change; never assigned as its reviewer. */
  author?: string;
}

export interface Reviewer {
  id: string;
  /** Maximum number of reviews the reviewer may hold. */
  capacity: number;
  /** Reviews already held before balancing. Defaults to 0. */
  currentLoad?: number;
}

export interface ReviewAssignment {
  requestId: string;
  reviewerId: string;
  /** 1-based capacity slot the request occupies for the reviewer. */
  slot: number;
}

export type OverloadWarning =
  | { kind: "reviewer-over-capacity"; reviewerId: string; load: number; capacity: number }
  | { kind: "request-unassigned"; requestId: string; reason: "no-eligible-reviewer" | "no-capacity" };

export interface ReviewLoadReport {
  /** In queue order. */
  assignments: ReviewAssignment[];
  /** Reviewer warnings sorted by reviewer id, then request warnings in queue order. */
  warnings: OverloadWarning[];
}

interface ReviewerState {
  id: string;
  capacity: number;
  load: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertUniqueIds(ids: readonly string[], kind: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`duplicate ${kind} id: ${id}`);
    seen.add(id);
  }
}

function assertCount(value: number, field: string, reviewerId: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`reviewer ${reviewerId}: ${field} must be a non-negative integer`);
  }
}

function compareReviewers(a: ReviewerState, b: ReviewerState): number {
  return (
    a.load - b.load ||
    b.capacity - b.load - (a.capacity - a.load) ||
    compareStrings(a.id, b.id)
  );
}

export function balanceReviewLoad(
  queue: readonly ReviewRequest[],
  reviewers: readonly Reviewer[],
): ReviewLoadReport {
  assertUniqueIds(queue.map((r) => r.id), "request");
  assertUniqueIds(reviewers.map((r) => r.id), "reviewer");
  for (const reviewer of reviewers) {
    assertCount(reviewer.capacity, "capacity", reviewer.id);
    assertCount(reviewer.currentLoad ?? 0, "currentLoad", reviewer.id);
  }

  const states: ReviewerState[] = reviewers
    .map((r) => ({ id: r.id, capacity: r.capacity, load: r.currentLoad ?? 0 }))
    .sort((a, b) => compareStrings(a.id, b.id));

  const warnings: OverloadWarning[] = states
    .filter((state) => state.load > state.capacity)
    .map((state) => ({
      kind: "reviewer-over-capacity",
      reviewerId: state.id,
      load: state.load,
      capacity: state.capacity,
    }));

  const assignments: ReviewAssignment[] = [];
  for (const request of queue) {
    const eligible = states.filter((state) => state.id !== request.author);
    if (eligible.length === 0) {
      warnings.push({ kind: "request-unassigned", requestId: request.id, reason: "no-eligible-reviewer" });
      continue;
    }
    const best = eligible.filter((state) => state.load < state.capacity).sort(compareReviewers)[0];
    if (best === undefined) {
      warnings.push({ kind: "request-unassigned", requestId: request.id, reason: "no-capacity" });
      continue;
    }
    best.load += 1;
    assignments.push({ requestId: request.id, reviewerId: best.id, slot: best.load });
  }

  return { assignments, warnings };
}
