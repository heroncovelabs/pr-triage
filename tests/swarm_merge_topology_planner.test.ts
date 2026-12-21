import { describe, expect, it } from "vitest";
import { buildMergeTopologyPlanner, planMergeTopology } from "../src/swarm_merge_topology_planner.js";
import type { TopologyTask } from "../src/swarm_merge_topology_planner.js";

function task(
  id: string,
  paths: string[],
  deps: { dependsOn?: string[]; requiresPaths?: string[] } = {},
): TopologyTask {
  return { id, paths, ...deps };
}

describe("planMergeTopology", () => {
  it("returns an empty plan for no tasks", () => {
    expect(planMergeTopology([])).toEqual({
      order: [],
      waves: [],
      serialized: [],
      cycles: [],
      blocked: [],
      unresolvedPaths: [],
    });
  });

  it("merges independent file-disjoint tasks in a single wave sorted by id", () => {
    const plan = planMergeTopology([task("c", ["src/c.ts"]), task("a", ["src/a.ts"]), task("b", ["src/b.ts"])]);
    expect(plan.waves).toEqual([["a", "b", "c"]]);
    expect(plan.order).toEqual(["a", "b", "c"]);
    expect(plan.serialized).toEqual([]);
  });

  it("orders explicit task dependencies topologically", () => {
    const plan = planMergeTopology([
      task("ui", ["src/ui.ts"], { dependsOn: ["api"] }),
      task("api", ["src/api.ts"], { dependsOn: ["schema"] }),
      task("schema", ["src/schema.ts"]),
      task("docs", ["README.md"]),
    ]);
    expect(plan.waves).toEqual([["docs", "schema"], ["api"], ["ui"]]);
    expect(plan.order).toEqual(["docs", "schema", "api", "ui"]);
  });

  it("waits for every branch of a diamond", () => {
    const plan = planMergeTopology([
      task("join", ["j.ts"], { dependsOn: ["left", "right"] }),
      task("left", ["l.ts"], { dependsOn: ["root"] }),
      task("right", ["r.ts"], { dependsOn: ["root"] }),
      task("root", ["root.ts"]),
    ]);
    expect(plan.waves).toEqual([["root"], ["left", "right"], ["join"]]);
  });

  it("resolves required files and directories to the tasks touching them", () => {
    const plan = planMergeTopology([
      task("consumer", ["src/app.ts"], { requiresPaths: ["src/lib/"] }),
      task("lib-a", ["src/lib/a.ts"]),
      task("lib-b", ["src/lib/nested/b.ts"]),
      task("types", ["src/types.ts"]),
      task("user", ["src/user.ts"], { requiresPaths: ["src/types.ts"] }),
      task("pkg", ["pkg/index.ts"]),
      task("pkg-user", ["bin/cli.ts"], { requiresPaths: ["pkg"] }),
    ]);
    expect(plan.waves).toEqual([
      ["lib-a", "lib-b", "pkg", "types"],
      ["consumer", "pkg-user", "user"],
    ]);
    expect(plan.unresolvedPaths).toEqual([]);
  });

  it("does not treat a file prefix as a directory match", () => {
    const plan = planMergeTopology([
      task("needs-src", ["b.ts"], { requiresPaths: ["src"] }),
      task("srcfoo", ["srcfoo/a.ts"]),
    ]);
    expect(plan.waves).toEqual([["needs-src", "srcfoo"]]);
    expect(plan.unresolvedPaths).toEqual([{ id: "needs-src", paths: ["src"] }]);
  });

  it("reports required paths no pending task provides without blocking the task", () => {
    const plan = planMergeTopology([
      task("a", ["a.ts"], { requiresPaths: ["main/only.ts", "b.ts", "./main\\only.ts"] }),
      task("b", ["b.ts"]),
    ]);
    expect(plan.waves).toEqual([["b"], ["a"]]);
    expect(plan.unresolvedPaths).toEqual([{ id: "a", paths: ["main/only.ts"] }]);
    expect(plan.blocked).toEqual([]);
  });

  it("ignores a task's own paths when resolving its requirements", () => {
    const plan = planMergeTopology([task("a", ["a.ts"], { requiresPaths: ["a.ts"] })]);
    expect(plan.waves).toEqual([["a"]]);
    expect(plan.cycles).toEqual([]);
    expect(plan.unresolvedPaths).toEqual([{ id: "a", paths: ["a.ts"] }]);
  });

  it("serializes tasks sharing files into separate waves and flags them", () => {
    const plan = planMergeTopology([
      task("a", ["src/shared.ts", "src/a.ts"]),
      task("b", ["src/shared.ts", "src/b.ts"]),
      task("c", ["src/shared.ts"]),
      task("d", ["src/d.ts"]),
    ]);
    expect(plan.waves).toEqual([["a", "d"], ["b"], ["c"]]);
    expect(plan.serialized).toEqual([
      { id: "b", after: ["a"], sharedFiles: ["src/shared.ts"] },
      { id: "c", after: ["a", "b"], sharedFiles: ["src/shared.ts"] },
    ]);
  });

  it("normalizes paths before detecting shared files", () => {
    const plan = planMergeTopology([task("a", ["./src\\a.ts"]), task("b", ["src//a.ts", "  "])]);
    expect(plan.waves).toEqual([["a"], ["b"]]);
    expect(plan.serialized).toEqual([{ id: "b", after: ["a"], sharedFiles: ["src/a.ts"] }]);
  });

  it("does not flag tasks that wait only for dependencies", () => {
    const plan = planMergeTopology([
      task("a", ["x.ts"]),
      task("b", ["x.ts"], { dependsOn: ["a"] }),
    ]);
    expect(plan.waves).toEqual([["a"], ["b"]]);
    expect(plan.serialized).toEqual([]);
  });

  it("treats tasks without paths as conflict-free", () => {
    const plan = planMergeTopology([task("empty", []), task("a", ["a.ts"])]);
    expect(plan.waves).toEqual([["a", "empty"]]);
  });

  it("flags cycles and blocks their members and downstream tasks", () => {
    const plan = planMergeTopology([
      task("a", ["a.ts"], { dependsOn: ["b"] }),
      task("b", ["b.ts"], { dependsOn: ["c"] }),
      task("c", ["c.ts"], { dependsOn: ["a"] }),
      task("self", ["s.ts"], { dependsOn: ["self"] }),
      task("down", ["d.ts"], { dependsOn: ["a"] }),
      task("further", ["f.ts"], { dependsOn: ["down"] }),
      task("ok", ["ok.ts"]),
    ]);
    expect(plan.cycles).toEqual([["a", "b", "c"], ["self"]]);
    expect(plan.waves).toEqual([["ok"]]);
    expect(plan.blocked).toEqual([
      { id: "a", reason: "cycle", dependencies: ["b"] },
      { id: "b", reason: "cycle", dependencies: ["c"] },
      { id: "c", reason: "cycle", dependencies: ["a"] },
      { id: "down", reason: "blocked_dependency", dependencies: ["a"] },
      { id: "further", reason: "blocked_dependency", dependencies: ["down"] },
      { id: "self", reason: "cycle", dependencies: ["self"] },
    ]);
  });

  it("detects cycles formed through path dependencies", () => {
    const plan = planMergeTopology([
      task("a", ["a.ts"], { requiresPaths: ["b.ts"] }),
      task("b", ["b.ts"], { requiresPaths: ["a.ts"] }),
    ]);
    expect(plan.cycles).toEqual([["a", "b"]]);
    expect(plan.waves).toEqual([]);
  });

  it("blocks tasks with unknown dependencies and their dependents", () => {
    const plan = planMergeTopology([
      task("a", ["a.ts"], { dependsOn: ["ghost", "c"] }),
      task("b", ["b.ts"], { dependsOn: ["a"] }),
      task("c", ["c.ts"]),
    ]);
    expect(plan.waves).toEqual([["c"]]);
    expect(plan.blocked).toEqual([
      { id: "a", reason: "missing_dependency", dependencies: ["ghost"] },
      { id: "b", reason: "blocked_dependency", dependencies: ["a"] },
    ]);
  });

  it("rejects duplicate task ids", () => {
    expect(() => planMergeTopology([task("a", ["a.ts"]), task("a", ["b.ts"])])).toThrow(
      "duplicate task id: a",
    );
  });

  it("produces the same plan regardless of input order", () => {
    const tasks = [
      task("a", ["src/core.ts", "src/a.ts"]),
      task("b", ["src/core.ts"], { dependsOn: ["c"] }),
      task("c", ["src/c.ts"], { requiresPaths: ["src/d.ts"] }),
      task("d", ["src/a.ts", "src/d.ts"]),
      task("e", ["docs/e.md"], { dependsOn: ["missing"] }),
      task("f", ["f.ts"], { dependsOn: ["g"] }),
      task("g", ["g.ts"], { dependsOn: ["f"] }),
    ];
    const expected = planMergeTopology(tasks);
    expect(planMergeTopology([...tasks].reverse())).toEqual(expected);
    expect(planMergeTopology([tasks[5], tasks[2], tasks[4], tasks[0], tasks[6], tasks[3], tasks[1]])).toEqual(
      expected,
    );
  });
});

describe("buildMergeTopologyPlanner", () => {
  it("matches planMergeTopology with default options", () => {
    const tasks = [task("a", ["x.ts"]), task("b", ["x.ts"]), task("c", ["c.ts"], { dependsOn: ["a"] })];
    expect(buildMergeTopologyPlanner().plan(tasks)).toEqual(planMergeTopology(tasks));
  });

  it("caps wave size without flagging capped tasks as serialized", () => {
    const planner = buildMergeTopologyPlanner({ maxWaveSize: 2 });
    const plan = planner.plan([
      task("a", ["a.ts"]),
      task("b", ["b.ts"]),
      task("c", ["c.ts"]),
      task("d", ["d.ts"], { dependsOn: ["a"] }),
    ]);
    expect(plan.waves).toEqual([["a", "b"], ["c", "d"]]);
    expect(plan.serialized).toEqual([]);
  });

  it("rejects invalid wave sizes", () => {
    expect(() => buildMergeTopologyPlanner({ maxWaveSize: 0 })).toThrow(RangeError);
    expect(() => buildMergeTopologyPlanner({ maxWaveSize: 1.5 })).toThrow(RangeError);
    expect(() => buildMergeTopologyPlanner({ maxWaveSize: Number.NaN })).toThrow(RangeError);
  });
});
