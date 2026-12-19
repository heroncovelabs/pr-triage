// Deterministic assignment of open pull-review items to reviewers.
//
// A reviewer is eligible for an item when it owns at least one of the item's
// paths. Ownership entries are directory-style prefixes matched on whole path
// segments: "src/api" owns "src/api" and "src/api/x.ts" but not "src/apix.ts".
// The entry "*" owns every path. Leading "./" or "/" and trailing "/" are
// ignored on both sides.
//
// Items are assigned one at a time, most constrained first (fewest eligible
// reviewers, then item id). Each item goes to the eligible reviewer with spare
// capacity that has, in order:
//   1. the lowest current load (open load plus items assigned so far),
//   2. the most of the item's paths owned,
//   3. the lexicographically smallest id.
// Items no reviewer owns, or whose owners are all at capacity, are reported as
// unassigned with the reason.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export interface ReviewerSlot {
  id: string;
  /** Path prefixes (or "*") this reviewer owns. */
  ownedPaths: readonly string[];
  /** Maximum number of open reviews the reviewer may hold. */
  capacity: number;
  /** Reviews already open for the reviewer before balancing. */
  openLoad: number;
}

export interface ReviewItem {
  id: string;
  /** Paths touched by the pull request under review. */
  paths: readonly string[];
}

export interface ReviewAssignment {
  itemId: string;
  reviewerId: string;
}

export type UnassignedReason = "no-owner" | "at-capacity";

export interface UnassignedItem {
  itemId: string;
  reason: UnassignedReason;
}

export interface ReviewerLoad {
  reviewerId: string;
  capacity: number;
  openLoad: number;
  assigned: number;
  /** openLoad + assigned. */
  load: number;
}

export interface ReviewerLoadPlan {
  /** Sorted by item id. */
  assignments: ReviewAssignment[];
  /** Sorted by item id. */
  unassigned: UnassignedItem[];
  /** Sorted by reviewer id. */
  loads: ReviewerLoad[];
}

interface ReviewerState {
  slot: ReviewerSlot;
  owned: string[];
  load: number;
  assigned: number;
}

interface Candidate {
  reviewer: ReviewerState;
  ownedCount: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(path: string): string {
  return path.trim().replace(/^(\.\/|\/)+/, "").replace(/\/+$/, "");
}

function owns(owned: readonly string[], path: string): boolean {
  return owned.some(
    (prefix) => prefix === "*" || path === prefix || path.startsWith(`${prefix}/`),
  );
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

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.reviewer.load - b.reviewer.load ||
    b.ownedCount - a.ownedCount ||
    compareStrings(a.reviewer.slot.id, b.reviewer.slot.id)
  );
}

export function balanceReviewerLoad(
  reviewers: readonly ReviewerSlot[],
  items: readonly ReviewItem[],
): ReviewerLoadPlan {
  assertUniqueIds(reviewers.map((r) => r.id), "reviewer");
  assertUniqueIds(items.map((i) => i.id), "item");
  for (const reviewer of reviewers) {
    assertCount(reviewer.capacity, "capacity", reviewer.id);
    assertCount(reviewer.openLoad, "openLoad", reviewer.id);
  }

  const states: ReviewerState[] = reviewers.map((slot) => ({
    slot,
    owned: slot.ownedPaths.map(normalizePath).filter((p) => p.length > 0),
    load: slot.openLoad,
    assigned: 0,
  }));

  const queue = items
    .map((item) => {
      const paths = item.paths.map(normalizePath).filter((p) => p.length > 0);
      const candidates: Candidate[] = states
        .map((reviewer) => ({
          reviewer,
          ownedCount: paths.filter((path) => owns(reviewer.owned, path)).length,
        }))
        .filter((candidate) => candidate.ownedCount > 0);
      return { item, candidates };
    })
    .sort(
      (a, b) =>
        a.candidates.length - b.candidates.length || compareStrings(a.item.id, b.item.id),
    );

  const assignments: ReviewAssignment[] = [];
  const unassigned: UnassignedItem[] = [];
  for (const { item, candidates } of queue) {
    if (candidates.length === 0) {
      unassigned.push({ itemId: item.id, reason: "no-owner" });
      continue;
    }
    const best = candidates
      .filter((candidate) => candidate.reviewer.load < candidate.reviewer.slot.capacity)
      .sort(compareCandidates)[0];
    if (best === undefined) {
      unassigned.push({ itemId: item.id, reason: "at-capacity" });
      continue;
    }
    best.reviewer.load += 1;
    best.reviewer.assigned += 1;
    assignments.push({ itemId: item.id, reviewerId: best.reviewer.slot.id });
  }

  assignments.sort((a, b) => compareStrings(a.itemId, b.itemId));
  unassigned.sort((a, b) => compareStrings(a.itemId, b.itemId));

  return {
    assignments,
    unassigned,
    loads: states
      .map((state) => ({
        reviewerId: state.slot.id,
        capacity: state.slot.capacity,
        openLoad: state.slot.openLoad,
        assigned: state.assigned,
        load: state.load,
      }))
      .sort((a, b) => compareStrings(a.reviewerId, b.reviewerId)),
  };
}
