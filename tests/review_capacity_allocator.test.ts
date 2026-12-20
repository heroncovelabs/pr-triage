import { describe, expect, it } from "vitest";
import { allocateReviewCapacity } from "../src/review_capacity_allocator.js";
import type { PendingReviewRequest, ReviewerCapacity } from "../src/review_capacity_allocator.js";

function reviewer(id: string, expertise: string[], capacity = 5, queueDepth = 0): ReviewerCapacity {
  return { id, expertise, capacity, queueDepth };
}

function request(id: string, areas: string[], priority?: number): PendingReviewRequest {
  return priority === undefined ? { id, areas } : { id, areas, priority };
}

function assignedTo(result: ReturnType<typeof allocateReviewCapacity>): Record<string, string | null> {
  return Object.fromEntries(result.map((a) => [a.requestId, a.reviewerId]));
}

describe("allocateReviewCapacity", () => {
  it("assigns a request to the reviewer with matching expertise", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["frontend"]), reviewer("bob", ["backend"])],
      [request("pr-1", ["backend"])],
    );
    expect(result).toEqual([
      { requestId: "pr-1", reviewerId: "bob", status: "assigned", matchedAreas: ["backend"] },
    ]);
  });

  it("prefers the reviewer covering the most requested areas", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 5, 0), reviewer("bob", ["api", "db"], 5, 3)],
      [request("pr-1", ["api", "db"])],
    );
    expect(result[0]).toMatchObject({ reviewerId: "bob", matchedAreas: ["api", "db"] });
  });

  it("breaks expertise ties by lowest queue depth", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 5, 2), reviewer("bob", ["api"], 5, 1)],
      [request("pr-1", ["api"])],
    );
    expect(assignedTo(result)).toEqual({ "pr-1": "bob" });
  });

  it("breaks queue depth ties by most remaining capacity", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 3, 1), reviewer("bob", ["api"], 6, 1)],
      [request("pr-1", ["api"])],
    );
    expect(assignedTo(result)).toEqual({ "pr-1": "bob" });
  });

  it("breaks full ties by reviewer id", () => {
    const result = allocateReviewCapacity(
      [reviewer("zed", ["api"]), reviewer("amy", ["api"])],
      [request("pr-1", ["api"])],
    );
    expect(assignedTo(result)).toEqual({ "pr-1": "amy" });
  });

  it("spreads requests across equally qualified reviewers as queues grow", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"]), reviewer("bob", ["api"])],
      [request("pr-1", ["api"]), request("pr-2", ["api"]), request("pr-3", ["api"]), request("pr-4", ["api"])],
    );
    expect(assignedTo(result)).toEqual({ "pr-1": "alice", "pr-2": "bob", "pr-3": "alice", "pr-4": "bob" });
  });

  it("respects capacity including the existing queue depth", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 2, 1)],
      [request("pr-1", ["api"]), request("pr-2", ["api"])],
    );
    expect(result).toEqual([
      { requestId: "pr-1", reviewerId: "alice", status: "assigned", matchedAreas: ["api"] },
      { requestId: "pr-2", reviewerId: null, status: "at-capacity", matchedAreas: [] },
    ]);
  });

  it("falls back to a less expert reviewer when the best one is full", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api", "db"], 1, 1), reviewer("bob", ["db"], 5, 4)],
      [request("pr-1", ["api", "db"])],
    );
    expect(result[0]).toMatchObject({ reviewerId: "bob", status: "assigned", matchedAreas: ["db"] });
  });

  it("reports requests nobody has expertise for", () => {
    const result = allocateReviewCapacity([reviewer("alice", ["api"])], [request("pr-1", ["mobile"])]);
    expect(result).toEqual([
      { requestId: "pr-1", reviewerId: null, status: "no-expertise", matchedAreas: [] },
    ]);
  });

  it("lets any reviewer take a request without areas", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 5, 2), reviewer("bob", [], 5, 0)],
      [request("pr-1", [])],
    );
    expect(result).toEqual([{ requestId: "pr-1", reviewerId: "bob", status: "assigned", matchedAreas: [] }]);
  });

  it("allocates higher priority requests first when capacity is scarce", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 1)],
      [request("pr-1", ["api"]), request("pr-2", ["api"], 10), request("pr-3", ["api"], -1)],
    );
    expect(result.map((a) => [a.requestId, a.reviewerId, a.status])).toEqual([
      ["pr-1", null, "at-capacity"],
      ["pr-2", "alice", "assigned"],
      ["pr-3", null, "at-capacity"],
    ]);
  });

  it("allocates equal priority requests in request id order", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", ["api"], 1)],
      [request("pr-b", ["api"]), request("pr-a", ["api"])],
    );
    expect(assignedTo(result)).toEqual({ "pr-a": "alice", "pr-b": null });
  });

  it("matches areas case-insensitively, trims them and ignores blanks and duplicates", () => {
    const result = allocateReviewCapacity(
      [reviewer("alice", [" API ", ""])],
      [request("pr-1", ["api", "Api", "  "])],
    );
    expect(result).toEqual([
      { requestId: "pr-1", reviewerId: "alice", status: "assigned", matchedAreas: ["api"] },
    ]);
  });

  it("returns records sorted by request id regardless of input order", () => {
    const reviewers = [reviewer("bob", ["db"]), reviewer("alice", ["api"])];
    const requests = [request("pr-3", ["db"]), request("pr-1", ["api"]), request("pr-2", ["ui"])];
    const forward = allocateReviewCapacity(reviewers, requests);
    const reversed = allocateReviewCapacity([...reviewers].reverse(), [...requests].reverse());
    expect(forward.map((a) => a.requestId)).toEqual(["pr-1", "pr-2", "pr-3"]);
    expect(reversed).toEqual(forward);
  });

  it("returns an empty list for no requests and marks all unassigned without reviewers", () => {
    expect(allocateReviewCapacity([reviewer("alice", ["api"])], [])).toEqual([]);
    expect(allocateReviewCapacity([], [request("pr-1", [])])).toEqual([
      { requestId: "pr-1", reviewerId: null, status: "no-expertise", matchedAreas: [] },
    ]);
  });

  it("treats zero capacity reviewers as full", () => {
    const result = allocateReviewCapacity([reviewer("alice", ["api"], 0)], [request("pr-1", ["api"])]);
    expect(result[0]).toMatchObject({ reviewerId: null, status: "at-capacity" });
  });

  it("does not mutate its inputs", () => {
    const reviewers = [reviewer("alice", ["API"], 2, 1)];
    const requests = [request("pr-1", ["api"], 1)];
    const snapshot = JSON.stringify({ reviewers, requests });
    allocateReviewCapacity(reviewers, requests);
    expect(JSON.stringify({ reviewers, requests })).toBe(snapshot);
  });

  it("rejects duplicate ids and invalid numbers", () => {
    expect(() => allocateReviewCapacity([reviewer("a", []), reviewer("a", [])], [])).toThrow(
      "duplicate reviewer id: a",
    );
    expect(() => allocateReviewCapacity([], [request("pr-1", []), request("pr-1", [])])).toThrow(
      "duplicate request id: pr-1",
    );
    expect(() => allocateReviewCapacity([reviewer("a", [], -1)], [])).toThrow(
      "reviewer a: capacity must be a non-negative integer",
    );
    expect(() => allocateReviewCapacity([reviewer("a", [], 2, 1.5)], [])).toThrow(
      "reviewer a: queueDepth must be a non-negative integer",
    );
    expect(() => allocateReviewCapacity([], [request("pr-1", [], Number.NaN)])).toThrow(
      "request pr-1: priority must be a finite number",
    );
  });
});
