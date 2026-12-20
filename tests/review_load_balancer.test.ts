import { describe, expect, it } from "vitest";
import { balanceReviewLoad } from "../src/review_load_balancer.js";
import type { ReviewAssignment, ReviewRequest, Reviewer } from "../src/review_load_balancer.js";

function request(id: string, author?: string): ReviewRequest {
  return author === undefined ? { id } : { id, author };
}

function reviewer(id: string, capacity: number, currentLoad?: number): Reviewer {
  return currentLoad === undefined ? { id, capacity } : { id, capacity, currentLoad };
}

function assignedTo(assignments: ReviewAssignment[]): Record<string, string> {
  return Object.fromEntries(assignments.map((a) => [a.requestId, a.reviewerId]));
}

describe("balanceReviewLoad", () => {
  it("assigns a request to the least loaded reviewer", () => {
    const report = balanceReviewLoad(
      [request("pr-1")],
      [reviewer("alice", 5, 2), reviewer("bob", 5, 1)],
    );
    expect(report.assignments).toEqual([{ requestId: "pr-1", reviewerId: "bob", slot: 2 }]);
    expect(report.warnings).toEqual([]);
  });

  it("round-robins evenly across equally loaded reviewers in queue order", () => {
    const report = balanceReviewLoad(
      [request("pr-1"), request("pr-2"), request("pr-3"), request("pr-4")],
      [reviewer("bob", 3), reviewer("alice", 3)],
    );
    expect(report.assignments).toEqual([
      { requestId: "pr-1", reviewerId: "alice", slot: 1 },
      { requestId: "pr-2", reviewerId: "bob", slot: 1 },
      { requestId: "pr-3", reviewerId: "alice", slot: 2 },
      { requestId: "pr-4", reviewerId: "bob", slot: 2 },
    ]);
  });

  it("preserves the injected queue order rather than sorting by id", () => {
    const report = balanceReviewLoad(
      [request("pr-9"), request("pr-1")],
      [reviewer("alice", 1), reviewer("bob", 1)],
    );
    expect(report.assignments.map((a) => a.requestId)).toEqual(["pr-9", "pr-1"]);
    expect(assignedTo(report.assignments)).toEqual({ "pr-9": "alice", "pr-1": "bob" });
  });

  it("breaks equal-load ties by most free slots before reviewer id", () => {
    const report = balanceReviewLoad(
      [request("pr-1")],
      [reviewer("alice", 2, 1), reviewer("bob", 4, 1)],
    );
    expect(assignedTo(report.assignments)).toEqual({ "pr-1": "bob" });
  });

  it("breaks full ties by lexicographically smallest reviewer id regardless of input order", () => {
    const a = balanceReviewLoad([request("pr-1")], [reviewer("carol", 2), reviewer("bob", 2)]);
    const b = balanceReviewLoad([request("pr-1")], [reviewer("bob", 2), reviewer("carol", 2)]);
    expect(a).toEqual(b);
    expect(assignedTo(a.assignments)).toEqual({ "pr-1": "bob" });
  });

  it("never assigns a request to its author", () => {
    const report = balanceReviewLoad(
      [request("pr-1", "alice"), request("pr-2", "bob")],
      [reviewer("alice", 2), reviewer("bob", 2)],
    );
    expect(assignedTo(report.assignments)).toEqual({ "pr-1": "bob", "pr-2": "alice" });
  });

  it("warns when the only reviewer is the author", () => {
    const report = balanceReviewLoad([request("pr-1", "alice")], [reviewer("alice", 3)]);
    expect(report.assignments).toEqual([]);
    expect(report.warnings).toEqual([
      { kind: "request-unassigned", requestId: "pr-1", reason: "no-eligible-reviewer" },
    ]);
  });

  it("warns about requests left over once every slot is filled", () => {
    const report = balanceReviewLoad(
      [request("pr-1"), request("pr-2"), request("pr-3")],
      [reviewer("alice", 1), reviewer("bob", 2, 1)],
    );
    expect(report.assignments).toEqual([
      { requestId: "pr-1", reviewerId: "alice", slot: 1 },
      { requestId: "pr-2", reviewerId: "bob", slot: 2 },
    ]);
    expect(report.warnings).toEqual([
      { kind: "request-unassigned", requestId: "pr-3", reason: "no-capacity" },
    ]);
  });

  it("warns about reviewers already over capacity and skips them", () => {
    const report = balanceReviewLoad(
      [request("pr-1")],
      [reviewer("zed", 1, 3), reviewer("alice", 2, 4), reviewer("bob", 2)],
    );
    expect(assignedTo(report.assignments)).toEqual({ "pr-1": "bob" });
    expect(report.warnings).toEqual([
      { kind: "reviewer-over-capacity", reviewerId: "alice", load: 4, capacity: 2 },
      { kind: "reviewer-over-capacity", reviewerId: "zed", load: 3, capacity: 1 },
    ]);
  });

  it("does not warn about a reviewer exactly at capacity", () => {
    const report = balanceReviewLoad([], [reviewer("alice", 2, 2)]);
    expect(report.warnings).toEqual([]);
  });

  it("treats zero capacity as no free slots", () => {
    const report = balanceReviewLoad([request("pr-1")], [reviewer("alice", 0)]);
    expect(report.assignments).toEqual([]);
    expect(report.warnings).toEqual([
      { kind: "request-unassigned", requestId: "pr-1", reason: "no-capacity" },
    ]);
  });

  it("returns an empty report for an empty queue", () => {
    expect(balanceReviewLoad([], [reviewer("alice", 1)])).toEqual({ assignments: [], warnings: [] });
  });

  it("reports every request as unassigned when there are no reviewers", () => {
    const report = balanceReviewLoad([request("pr-1"), request("pr-2")], []);
    expect(report.assignments).toEqual([]);
    expect(report.warnings).toEqual([
      { kind: "request-unassigned", requestId: "pr-1", reason: "no-eligible-reviewer" },
      { kind: "request-unassigned", requestId: "pr-2", reason: "no-eligible-reviewer" },
    ]);
  });

  it("does not mutate its inputs and is deterministic across runs", () => {
    const queue = [request("pr-1"), request("pr-2", "bob")];
    const reviewers = [reviewer("bob", 2, 1), reviewer("alice", 1)];
    const snapshot = JSON.stringify({ queue, reviewers });
    const first = balanceReviewLoad(queue, reviewers);
    const second = balanceReviewLoad(queue, reviewers);
    expect(second).toEqual(first);
    expect(JSON.stringify({ queue, reviewers })).toBe(snapshot);
  });

  it("rejects duplicate request ids", () => {
    expect(() => balanceReviewLoad([request("pr-1"), request("pr-1")], [reviewer("alice", 2)])).toThrow(
      "duplicate request id: pr-1",
    );
  });

  it("rejects duplicate reviewer ids", () => {
    expect(() => balanceReviewLoad([], [reviewer("alice", 1), reviewer("alice", 2)])).toThrow(
      "duplicate reviewer id: alice",
    );
  });

  it.each([
    ["negative capacity", reviewer("alice", -1), "capacity"],
    ["fractional capacity", reviewer("alice", 1.5), "capacity"],
    ["negative current load", reviewer("alice", 1, -2), "currentLoad"],
    ["non-finite current load", reviewer("alice", 1, Number.NaN), "currentLoad"],
  ])("rejects %s", (_label, bad, field) => {
    expect(() => balanceReviewLoad([], [bad])).toThrow(
      `reviewer alice: ${field} must be a non-negative integer`,
    );
  });
});
