import { describe, expect, it } from "vitest";
import { balanceReviewerLoad } from "../src/reviewer_load_balancer.js";
import type { ReviewItem, ReviewerSlot } from "../src/reviewer_load_balancer.js";

function slot(id: string, ownedPaths: string[], capacity = 5, openLoad = 0): ReviewerSlot {
  return { id, ownedPaths, capacity, openLoad };
}

function item(id: string, ...paths: string[]): ReviewItem {
  return { id, paths };
}

function assignedTo(plan: ReturnType<typeof balanceReviewerLoad>): Record<string, string> {
  return Object.fromEntries(plan.assignments.map((a) => [a.itemId, a.reviewerId]));
}

describe("balanceReviewerLoad", () => {
  it("assigns to the owner with the lowest current open load", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src"], 5, 2), slot("bob", ["src"], 5, 0)],
      [item("pr-1", "src/a.ts")],
    );
    expect(plan.assignments).toEqual([{ itemId: "pr-1", reviewerId: "bob" }]);
    expect(plan.unassigned).toEqual([]);
  });

  it("spreads items evenly across equally loaded owners", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src"]), slot("bob", ["src"])],
      [item("pr-1", "src/a.ts"), item("pr-2", "src/b.ts"), item("pr-3", "src/c.ts"), item("pr-4", "src/d.ts")],
    );
    expect(assignedTo(plan)).toEqual({
      "pr-1": "alice",
      "pr-2": "bob",
      "pr-3": "alice",
      "pr-4": "bob",
    });
    expect(plan.loads.map((l) => l.load)).toEqual([2, 2]);
  });

  it("respects path ownership even when a non-owner is idle", () => {
    const plan = balanceReviewerLoad(
      [slot("docs-owner", ["docs"], 5, 4), slot("idle", ["src"], 5, 0)],
      [item("pr-1", "docs/guide.md")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "docs-owner" });
  });

  it("breaks load ties by the number of item paths owned", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src/api"]), slot("bob", ["src/api", "src/web"])],
      [item("pr-1", "src/api/a.ts", "src/web/b.ts")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "bob" });
  });

  it("prefers lower load over broader ownership", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src/api"], 5, 0), slot("bob", ["src/api", "src/web"], 5, 1)],
      [item("pr-1", "src/api/a.ts", "src/web/b.ts")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "alice" });
  });

  it("breaks full ties by reviewer id regardless of input order", () => {
    const plan = balanceReviewerLoad(
      [slot("zed", ["src"]), slot("amy", ["src"])],
      [item("pr-1", "src/a.ts")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "amy" });
  });

  it("never exceeds capacity and reports overflow as at-capacity", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src"], 2, 1)],
      [item("pr-1", "src/a.ts"), item("pr-2", "src/b.ts")],
    );
    expect(plan.assignments).toEqual([{ itemId: "pr-1", reviewerId: "alice" }]);
    expect(plan.unassigned).toEqual([{ itemId: "pr-2", reason: "at-capacity" }]);
    expect(plan.loads).toEqual([
      { reviewerId: "alice", capacity: 2, openLoad: 1, assigned: 1, load: 2 },
    ]);
  });

  it("treats reviewers already over capacity and zero-capacity reviewers as full", () => {
    const plan = balanceReviewerLoad(
      [slot("over", ["src"], 1, 3), slot("zero", ["src"], 0, 0)],
      [item("pr-1", "src/a.ts")],
    );
    expect(plan.assignments).toEqual([]);
    expect(plan.unassigned).toEqual([{ itemId: "pr-1", reason: "at-capacity" }]);
  });

  it("reports items without any owning reviewer as no-owner", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["src"])],
      [item("pr-1", "infra/main.tf"), item("pr-2"), item("pr-3", "src/a.ts")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-3": "alice" });
    expect(plan.unassigned).toEqual([
      { itemId: "pr-1", reason: "no-owner" },
      { itemId: "pr-2", reason: "no-owner" },
    ]);
  });

  it("matches ownership on whole path segments", () => {
    const plan = balanceReviewerLoad(
      [slot("api", ["src/api"])],
      [item("pr-1", "src/apix.ts"), item("pr-2", "src/api"), item("pr-3", "src/api/deep/x.ts")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-2": "api", "pr-3": "api" });
    expect(plan.unassigned).toEqual([{ itemId: "pr-1", reason: "no-owner" }]);
  });

  it("normalizes leading ./ or / and trailing slashes", () => {
    const plan = balanceReviewerLoad(
      [slot("alice", ["/src/api/"]), slot("bob", ["./docs"])],
      [item("pr-1", "./src/api/a.ts"), item("pr-2", "/docs/readme.md")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "alice", "pr-2": "bob" });
  });

  it("lets a * owner review any path", () => {
    const plan = balanceReviewerLoad(
      [slot("lead", ["*"])],
      [item("pr-1", "anything/at/all.txt")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-1": "lead" });
  });

  it("assigns the most constrained items first to avoid avoidable overflow", () => {
    // pr-a can go to alice or bob; pr-b only to alice. Each holds one review.
    const plan = balanceReviewerLoad(
      [slot("alice", ["src", "docs"], 1), slot("bob", ["src"], 1)],
      [item("pr-a", "src/a.ts"), item("pr-b", "docs/b.md")],
    );
    expect(assignedTo(plan)).toEqual({ "pr-a": "bob", "pr-b": "alice" });
    expect(plan.unassigned).toEqual([]);
  });

  it("produces identical output for permuted inputs", () => {
    const reviewers = [
      slot("alice", ["src"], 3, 1),
      slot("bob", ["src", "docs"], 2, 0),
      slot("carol", ["docs"], 1, 0),
    ];
    const items = [
      item("pr-1", "src/a.ts"),
      item("pr-2", "docs/x.md"),
      item("pr-3", "src/b.ts", "docs/y.md"),
      item("pr-4", "src/c.ts"),
      item("pr-5", "ops/z.sh"),
    ];
    const expected = balanceReviewerLoad(reviewers, items);
    const permuted = balanceReviewerLoad([...reviewers].reverse(), [...items].reverse());
    expect(permuted).toEqual(expected);
    expect(expected.loads.every((l) => l.load <= l.capacity || l.assigned === 0)).toBe(true);
  });

  it("does not mutate its inputs", () => {
    const reviewers = [slot("alice", ["src/"], 2, 1)];
    const items = [item("pr-1", "./src/a.ts")];
    const snapshot = JSON.parse(JSON.stringify({ reviewers, items }));
    balanceReviewerLoad(reviewers, items);
    expect({ reviewers, items }).toEqual(snapshot);
  });

  it("returns an empty plan for empty inputs", () => {
    expect(balanceReviewerLoad([], [])).toEqual({ assignments: [], unassigned: [], loads: [] });
    expect(balanceReviewerLoad([], [item("pr-1", "src/a.ts")]).unassigned).toEqual([
      { itemId: "pr-1", reason: "no-owner" },
    ]);
  });

  it("rejects duplicate reviewer or item ids", () => {
    expect(() => balanceReviewerLoad([slot("a", ["src"]), slot("a", ["docs"])], [])).toThrow(
      "duplicate reviewer id: a",
    );
    expect(() =>
      balanceReviewerLoad([slot("a", ["src"])], [item("pr-1", "src/a"), item("pr-1", "src/b")]),
    ).toThrow("duplicate item id: pr-1");
  });

  it("rejects negative or fractional capacity and open load", () => {
    expect(() => balanceReviewerLoad([slot("a", ["src"], -1)], [])).toThrow(
      "reviewer a: capacity must be a non-negative integer",
    );
    expect(() => balanceReviewerLoad([slot("a", ["src"], 1.5)], [])).toThrow(/capacity/);
    expect(() => balanceReviewerLoad([slot("a", ["src"], 2, -1)], [])).toThrow(
      "reviewer a: openLoad must be a non-negative integer",
    );
  });
});
