import { describe, expect, it } from "vitest";
import { planMergeQueue, sharedFiles } from "../src/swarm_merge_queue.js";
import type { MergeCandidate } from "../src/swarm_merge_queue.js";

function branch(id: string, files: string[], dependsOn?: string[]): MergeCandidate {
  return { id, files, dependsOn };
}

describe("sharedFiles", () => {
  it("returns the sorted intersection", () => {
    expect(sharedFiles(new Set(["b.ts", "a.ts", "c.ts"]), new Set(["c.ts", "a.ts"]))).toEqual([
      "a.ts",
      "c.ts",
    ]);
    expect(sharedFiles(new Set(["a.ts"]), new Set())).toEqual([]);
  });
});

describe("planMergeQueue", () => {
  it("returns an empty plan for no branches", () => {
    expect(planMergeQueue([])).toEqual({ order: [], batches: [], blocked: [] });
  });

  it("puts file-disjoint independent branches into a single batch", () => {
    const plan = planMergeQueue([
      branch("c", ["src/c.ts"]),
      branch("a", ["src/a.ts"]),
      branch("b", ["src/b.ts"]),
    ]);
    expect(plan.batches).toEqual([["a", "b", "c"]]);
    expect(plan.order.map((entry) => [entry.id, entry.position, entry.batch])).toEqual([
      ["a", 0, 0],
      ["b", 1, 0],
      ["c", 2, 0],
    ]);
    expect(plan.order.every((entry) => entry.conflictsWith.length === 0)).toBe(true);
    expect(plan.blocked).toEqual([]);
  });

  it("splits overlapping branches into separate batches and reports the conflict", () => {
    const plan = planMergeQueue([
      branch("a", ["src/shared.ts", "src/a.ts"]),
      branch("b", ["src/shared.ts"]),
    ]);
    expect(plan.batches).toEqual([["b"], ["a"]]);
    expect(plan.order[1]).toEqual({
      id: "a",
      position: 1,
      batch: 1,
      conflictsWith: ["b"],
      sharedFiles: ["src/shared.ts"],
    });
  });

  it("schedules low-overlap branches first so hotspots wait for later batches", () => {
    // `hub` overlaps both leaves; the leaves overlap only `hub`.
    const plan = planMergeQueue([
      branch("hub", ["x.ts", "y.ts"]),
      branch("left", ["x.ts"]),
      branch("right", ["y.ts"]),
    ]);
    expect(plan.batches).toEqual([["left", "right"], ["hub"]]);
    expect(plan.order[2].conflictsWith).toEqual(["left", "right"]);
    expect(plan.order[2].sharedFiles).toEqual(["x.ts", "y.ts"]);
  });

  it("respects dependencies even when files are disjoint", () => {
    const plan = planMergeQueue([
      branch("api", ["src/api.ts"], ["schema"]),
      branch("schema", ["src/schema.ts"]),
      branch("ui", ["src/ui.ts"], ["api"]),
      branch("docs", ["README.md"]),
    ]);
    expect(plan.batches).toEqual([["docs", "schema"], ["api"], ["ui"]]);
    expect(plan.order.map((entry) => entry.id)).toEqual(["docs", "schema", "api", "ui"]);
  });

  it("waits for all dependencies of a diamond", () => {
    const plan = planMergeQueue([
      branch("root", ["r.ts"]),
      branch("left", ["l.ts"], ["root"]),
      branch("right", ["r2.ts"], ["root"]),
      branch("join", ["j.ts"], ["left", "right"]),
    ]);
    expect(plan.batches).toEqual([["root"], ["left", "right"], ["join"]]);
  });

  it("normalizes paths before comparing overlap", () => {
    const plan = planMergeQueue([
      branch("a", ["./src\\a.ts"]),
      branch("b", ["src//a.ts", "  "]),
    ]);
    expect(plan.batches).toEqual([["a"], ["b"]]);
    expect(plan.order[1].sharedFiles).toEqual(["src/a.ts"]);
  });

  it("treats branches without files as conflict-free", () => {
    const plan = planMergeQueue([branch("empty", []), branch("a", ["a.ts"])]);
    expect(plan.batches).toEqual([["empty", "a"]]);
  });

  it("ignores duplicated dependency ids", () => {
    const plan = planMergeQueue([branch("a", ["a.ts"]), branch("b", ["b.ts"], ["a", "a"])]);
    expect(plan.batches).toEqual([["a"], ["b"]]);
  });

  it("blocks branches with unknown dependencies and their dependents", () => {
    const plan = planMergeQueue([
      branch("a", ["a.ts"], ["ghost"]),
      branch("b", ["b.ts"], ["a"]),
      branch("c", ["c.ts"]),
    ]);
    expect(plan.batches).toEqual([["c"]]);
    expect(plan.blocked).toEqual([
      { id: "a", reason: "missing_dependency", dependencies: ["ghost"] },
      { id: "b", reason: "blocked_dependency", dependencies: ["a"] },
    ]);
  });

  it("blocks dependency cycles, self-dependencies, and branches downstream of them", () => {
    const plan = planMergeQueue([
      branch("a", ["a.ts"], ["b"]),
      branch("b", ["b.ts"], ["a"]),
      branch("self", ["s.ts"], ["self"]),
      branch("down", ["d.ts"], ["a"]),
      branch("ok", ["ok.ts"]),
    ]);
    expect(plan.batches).toEqual([["ok"]]);
    expect(plan.blocked).toEqual([
      { id: "a", reason: "cycle", dependencies: ["b"] },
      { id: "b", reason: "cycle", dependencies: ["a"] },
      { id: "down", reason: "blocked_dependency", dependencies: ["a"] },
      { id: "self", reason: "cycle", dependencies: ["self"] },
    ]);
  });

  it("blocks duplicate ids and branches depending on them", () => {
    const plan = planMergeQueue([
      branch("dup", ["a.ts"]),
      branch("dup", ["b.ts"]),
      branch("child", ["c.ts"], ["dup"]),
      branch("ok", ["d.ts"]),
    ]);
    expect(plan.batches).toEqual([["ok"]]);
    expect(plan.blocked).toEqual([
      { id: "child", reason: "blocked_dependency", dependencies: ["dup"] },
      { id: "dup", reason: "duplicate_id", dependencies: [] },
    ]);
  });

  it("produces the same plan regardless of input order", () => {
    const branches = [
      branch("a", ["src/core.ts", "src/a.ts"]),
      branch("b", ["src/core.ts"], ["c"]),
      branch("c", ["src/c.ts"]),
      branch("d", ["src/a.ts", "src/d.ts"]),
      branch("e", ["docs/e.md"], ["missing"]),
    ];
    const expected = planMergeQueue(branches);
    expect(planMergeQueue([...branches].reverse())).toEqual(expected);
    expect(planMergeQueue([branches[2], branches[4], branches[0], branches[3], branches[1]])).toEqual(
      expected,
    );
  });

  it("never places overlapping branches in the same batch", () => {
    const plan = planMergeQueue([
      branch("a", ["1.ts", "2.ts"]),
      branch("b", ["2.ts", "3.ts"]),
      branch("c", ["3.ts", "4.ts"]),
      branch("d", ["4.ts", "1.ts"]),
      branch("e", ["5.ts"]),
    ]);
    const files = new Map([
      ["a", ["1.ts", "2.ts"]],
      ["b", ["2.ts", "3.ts"]],
      ["c", ["3.ts", "4.ts"]],
      ["d", ["4.ts", "1.ts"]],
      ["e", ["5.ts"]],
    ]);
    for (const batch of plan.batches) {
      const touched = batch.flatMap((id) => files.get(id) ?? []);
      expect(new Set(touched).size).toBe(touched.length);
    }
    expect(plan.order).toHaveLength(5);
    expect(plan.batches).toEqual([["e", "a", "c"], ["b", "d"]]);
  });
});
