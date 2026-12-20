// Deterministic allocation of pending review requests across reviewers.
//
// Expertise areas are compared case-insensitively after trimming; blank areas
// are ignored. A reviewer is eligible for a request when it has spare capacity
// (queue depth plus requests allocated so far is below capacity) and shares at
// least one area with the request. A request that lists no areas may go to any
// reviewer with spare capacity.
//
// Requests are allocated one at a time, highest priority first (missing
// priority counts as 0), then by request id. Each request goes to the eligible
// reviewer that has, in order:
//   1. the most of the request's areas in its expertise,
//   2. the lowest current queue depth (initial depth plus allocations so far),
//   3. the most remaining capacity,
//   4. the lexicographically smallest id.
// Requests nobody can take are reported with a null reviewer and the reason.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export interface ReviewerCapacity {
  id: string;
  /** Maximum number of reviews the reviewer may have queued. */
  capacity: number;
  /** Reviews already queued for the reviewer before allocation. */
  queueDepth: number;
  /** Areas (languages, components, domains) the reviewer is expert in. */
  expertise: readonly string[];
}

export interface PendingReviewRequest {
  id: string;
  /** Areas the request touches; empty means any reviewer may take it. */
  areas: readonly string[];
  /** Higher values are allocated first. Defaults to 0. */
  priority?: number;
}

export type AllocationStatus = "assigned" | "no-expertise" | "at-capacity";

export interface ReviewAssignment {
  requestId: string;
  /** null when the request could not be allocated. */
  reviewerId: string | null;
  status: AllocationStatus;
  /** Normalized request areas covered by the chosen reviewer, sorted. */
  matchedAreas: string[];
}

interface ReviewerState {
  reviewer: ReviewerCapacity;
  expertise: Set<string>;
  depth: number;
}

interface Candidate {
  state: ReviewerState;
  matchedAreas: string[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeAreas(areas: readonly string[]): string[] {
  const unique = new Set(areas.map((area) => area.trim().toLowerCase()).filter((a) => a !== ""));
  return [...unique].sort(compareStrings);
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

function priorityOf(request: PendingReviewRequest): number {
  const priority = request.priority ?? 0;
  if (!Number.isFinite(priority)) {
    throw new Error(`request ${request.id}: priority must be a finite number`);
  }
  return priority;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  const spareA = a.state.reviewer.capacity - a.state.depth;
  const spareB = b.state.reviewer.capacity - b.state.depth;
  return (
    b.matchedAreas.length - a.matchedAreas.length ||
    a.state.depth - b.state.depth ||
    spareB - spareA ||
    compareStrings(a.state.reviewer.id, b.state.reviewer.id)
  );
}

export function allocateReviewCapacity(
  reviewers: readonly ReviewerCapacity[],
  requests: readonly PendingReviewRequest[],
): ReviewAssignment[] {
  assertUniqueIds(reviewers.map((r) => r.id), "reviewer");
  assertUniqueIds(requests.map((r) => r.id), "request");
  for (const reviewer of reviewers) {
    assertCount(reviewer.capacity, "capacity", reviewer.id);
    assertCount(reviewer.queueDepth, "queueDepth", reviewer.id);
  }

  const states: ReviewerState[] = reviewers.map((reviewer) => ({
    reviewer,
    expertise: new Set(normalizeAreas(reviewer.expertise)),
    depth: reviewer.queueDepth,
  }));

  const queue = requests
    .map((request) => ({ request, priority: priorityOf(request), areas: normalizeAreas(request.areas) }))
    .sort((a, b) => b.priority - a.priority || compareStrings(a.request.id, b.request.id));

  const assignments: ReviewAssignment[] = [];
  for (const { request, areas } of queue) {
    const qualified: Candidate[] = states
      .map((state) => ({ state, matchedAreas: areas.filter((area) => state.expertise.has(area)) }))
      .filter((candidate) => areas.length === 0 || candidate.matchedAreas.length > 0);
    if (qualified.length === 0) {
      assignments.push({ requestId: request.id, reviewerId: null, status: "no-expertise", matchedAreas: [] });
      continue;
    }
    const best = qualified
      .filter((candidate) => candidate.state.depth < candidate.state.reviewer.capacity)
      .sort(compareCandidates)[0];
    if (best === undefined) {
      assignments.push({ requestId: request.id, reviewerId: null, status: "at-capacity", matchedAreas: [] });
      continue;
    }
    best.state.depth += 1;
    assignments.push({
      requestId: request.id,
      reviewerId: best.state.reviewer.id,
      status: "assigned",
      matchedAreas: best.matchedAreas,
    });
  }

  return assignments.sort((a, b) => compareStrings(a.requestId, b.requestId));
}
