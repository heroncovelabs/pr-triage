import { describe, expect, it } from "vitest";
import {
  planStackRebaseOrder,
  type StackPullRequest,
  type StackRebasePlan,
} from "../src/stack_rebase_order_planner.js";

function batchIds(plan: StackRebasePlan): string[][] {
  return plan.batches.map((batch) => batch.map((step) => step.id));
}

const LINEAR_STACK: StackPullRequest[] = [
  { id: "pr-3", baseBranch: "feat/b", headBranch: "feat/c" },
  { id: "pr-1", baseBranch: "main", headBranch: "feat/a" },
  { id: "pr-2", baseBranch: "feat/a", headBranch: "feat/b" },
];

describe("planStackRebaseOrder", () => {
  describe("happy paths", () => {
    it("returns an empty ok plan for an empty stack", () => {
      expect(planStackRebaseOrder([])).toEqual({
        status: "ok",
        batches: [],
        order: [],
        roots: [],
        cycles: [],
        blocked: [],
      });
    });

    it("orders a linear stack by base/head relations", () => {
      const plan = planStackRebaseOrder(LINEAR_STACK);
      expect(plan.status).toBe("ok");
      expect(plan.order).toEqual(["pr-1", "pr-2", "pr-3"]);
      expect(plan.roots).toEqual(["pr-1"]);
      expect(plan.batches).toEqual([
        [{ id: "pr-1", headBranch: "feat/a", onto: "main", dependsOn: [] }],
        [{ id: "pr-2", headBranch: "feat/b", onto: "feat/a", dependsOn: ["pr-1"] }],
        [{ id: "pr-3", headBranch: "feat/c", onto: "feat/b", dependsOn: ["pr-2"] }],
      ]);
    });

    it("groups siblings into one batch sorted by id", () => {
      const plan = planStackRebaseOrder([
        { id: "c", baseBranch: "root", headBranch: "c-branch" },
        { id: "a", baseBranch: "main", headBranch: "root" },
        { id: "b", baseBranch: "root", headBranch: "b-branch" },
        { id: "z", baseBranch: "develop", headBranch: "z-branch" },
      ]);
      expect(batchIds(plan)).toEqual([["a", "z"], ["b", "c"]]);
      expect(plan.roots).toEqual(["a", "z"]);
    });

    it("honours explicit dependsOn edges in addition to base branches", () => {
      const plan = planStackRebaseOrder([
        { id: "a", baseBranch: "main", headBranch: "a" },
        { id: "b", baseBranch: "main", headBranch: "b", dependsOn: ["a"] },
        { id: "c", baseBranch: "b", headBranch: "c", dependsOn: ["a", "a"] },
      ]);
      expect(batchIds(plan)).toEqual([["a"], ["b"], ["c"]]);
      expect(plan.batches[2][0].dependsOn).toEqual(["a", "b"]);
    });

    it("places a diamond join after its deepest dependency", () => {
      const plan = planStackRebaseOrder([
        { id: "base", baseBranch: "main", headBranch: "base" },
        { id: "left", baseBranch: "base", headBranch: "left" },
        { id: "mid", baseBranch: "left", headBranch: "mid" },
        { id: "right", baseBranch: "base", headBranch: "right" },
        { id: "join", baseBranch: "mid", headBranch: "join", dependsOn: ["right"] },
      ]);
      expect(batchIds(plan)).toEqual([["base"], ["left", "right"], ["mid"], ["join"]]);
    });

    it("splits large levels by maxBatchSize in id order", () => {
      const prs: StackPullRequest[] = ["d", "b", "e", "a", "c"].map((id) => ({
        id,
        baseBranch: "main",
        headBranch: `feat/${id}`,
      }));
      const plan = planStackRebaseOrder(prs, { maxBatchSize: 2 });
      expect(batchIds(plan)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
      expect(plan.order).toEqual(["a", "b", "c", "d", "e"]);
    });

    it("is independent of input order and does not mutate the input", () => {
      const snapshot = JSON.parse(JSON.stringify(LINEAR_STACK));
      const forward = planStackRebaseOrder(LINEAR_STACK);
      const reversed = planStackRebaseOrder([...LINEAR_STACK].reverse());
      expect(reversed).toEqual(forward);
      expect(LINEAR_STACK).toEqual(snapshot);
    });
  });

  describe("cycles", () => {
    it("reports a two-node cycle and blocks downstream pull requests", () => {
      const plan = planStackRebaseOrder([
        { id: "ok", baseBranch: "main", headBranch: "ok" },
        { id: "x", baseBranch: "y", headBranch: "x" },
        { id: "y", baseBranch: "x", headBranch: "y" },
        { id: "child", baseBranch: "x", headBranch: "child" },
      ]);
      expect(plan).toEqual({
        status: "cycle",
        batches: [],
        order: [],
        roots: ["ok"],
        cycles: [["x", "y"]],
        blocked: ["child", "x", "y"],
      });
    });

    it("detects a self-dependency via dependsOn and head equal to base", () => {
      const plan = planStackRebaseOrder([
        { id: "self", baseBranch: "main", headBranch: "self", dependsOn: ["self"] },
        { id: "loop", baseBranch: "loop", headBranch: "loop" },
      ]);
      expect(plan.status).toBe("cycle");
      expect(plan.cycles).toEqual([["loop"], ["self"]]);
      expect(plan.blocked).toEqual(["loop", "self"]);
    });

    it("reports several independent cycles sorted by first id", () => {
      const plan = planStackRebaseOrder([
        { id: "q", baseBranch: "p", headBranch: "q" },
        { id: "p", baseBranch: "r", headBranch: "p" },
        { id: "r", baseBranch: "q", headBranch: "r" },
        { id: "b", baseBranch: "main", headBranch: "b", dependsOn: ["a"] },
        { id: "a", baseBranch: "main", headBranch: "a", dependsOn: ["b"] },
      ]);
      expect(plan.cycles).toEqual([["a", "b"], ["p", "q", "r"]]);
      expect(plan.roots).toEqual([]);
    });
  });

  describe("validation", () => {
    it("rejects duplicate ids and duplicate head branches", () => {
      expect(() =>
        planStackRebaseOrder([
          { id: "a", baseBranch: "main", headBranch: "a" },
          { id: "a", baseBranch: "main", headBranch: "b" },
        ]),
      ).toThrow(/Duplicate pull request id/);
      expect(() =>
        planStackRebaseOrder([
          { id: "a", baseBranch: "main", headBranch: "same" },
          { id: "b", baseBranch: "main", headBranch: "same" },
        ]),
      ).toThrow(/Duplicate head branch/);
    });

    it("rejects unknown dependsOn ids", () => {
      expect(() =>
        planStackRebaseOrder([{ id: "a", baseBranch: "main", headBranch: "a", dependsOn: ["ghost"] }]),
      ).toThrow(/unknown pull request "ghost"/);
    });

    it("rejects malformed input", () => {
      expect(() => planStackRebaseOrder(null as unknown as StackPullRequest[])).toThrow(TypeError);
      expect(() => planStackRebaseOrder([null as unknown as StackPullRequest])).toThrow(TypeError);
      expect(() =>
        planStackRebaseOrder([{ id: "", baseBranch: "main", headBranch: "a" }]),
      ).toThrow(TypeError);
      expect(() =>
        planStackRebaseOrder([
          { id: "a", baseBranch: "main", headBranch: "a", dependsOn: "b" as unknown as string[] },
        ]),
      ).toThrow(TypeError);
      expect(() => planStackRebaseOrder([], null as unknown as object)).toThrow(TypeError);
    });

    it("rejects a non positive-integer maxBatchSize", () => {
      for (const maxBatchSize of [0, -1, 1.5, Number.NaN]) {
        expect(() => planStackRebaseOrder([], { maxBatchSize })).toThrow(RangeError);
      }
    });
  });
});
