import { describe, expect, it } from "vitest";
import {
  buildWaveDependencyGraph,
  type WaveDependencyNode,
} from "../src/swarm_wave_dependency_graph.js";

function node(id: string, ...depends_on: string[]): WaveDependencyNode {
  return depends_on.length === 0 ? { id } : { id, depends_on };
}

describe("buildWaveDependencyGraph", () => {
  it("returns an empty graph for an empty wave", () => {
    expect(buildWaveDependencyGraph([])).toEqual({
      nodes: [],
      edges: [],
      dependencies: {},
      dependents: {},
      missingDependencies: [],
      cycles: [],
      hasCycle: false,
      waves: [],
      order: [],
      blocked: [],
    });
  });

  it("puts independent items in a single sorted wave", () => {
    const graph = buildWaveDependencyGraph([node("c"), node("a"), node("b")]);
    expect(graph.waves).toEqual([["a", "b", "c"]]);
    expect(graph.order).toEqual(["a", "b", "c"]);
    expect(graph.edges).toEqual([]);
    expect(graph.hasCycle).toBe(false);
  });

  it("orders a linear chain one item per wave", () => {
    const graph = buildWaveDependencyGraph([node("c", "b"), node("b", "a"), node("a")]);
    expect(graph.waves).toEqual([["a"], ["b"], ["c"]]);
    expect(graph.order).toEqual(["a", "b", "c"]);
    expect(graph.edges).toEqual([
      { dependency: "a", dependent: "b" },
      { dependency: "b", dependent: "c" },
    ]);
    expect(graph.dependencies).toEqual({ a: [], b: ["a"], c: ["b"] });
    expect(graph.dependents).toEqual({ a: ["b"], b: ["c"], c: [] });
  });

  it("places an item one layer below its deepest dependency", () => {
    // d depends on a (depth 0) and c (depth 2), so it lands in layer 3.
    const graph = buildWaveDependencyGraph([
      node("a"),
      node("b", "a"),
      node("c", "b"),
      node("d", "a", "c"),
      node("e", "a"),
    ]);
    expect(graph.waves).toEqual([["a"], ["b", "e"], ["c"], ["d"]]);
    expect(graph.order).toEqual(["a", "b", "e", "c", "d"]);
  });

  it("handles a diamond", () => {
    const graph = buildWaveDependencyGraph([
      node("top"),
      node("left", "top"),
      node("right", "top"),
      node("bottom", "right", "left"),
    ]);
    expect(graph.waves).toEqual([["top"], ["left", "right"], ["bottom"]]);
    expect(graph.dependencies.bottom).toEqual(["left", "right"]);
    expect(graph.dependents.top).toEqual(["left", "right"]);
  });

  it("produces an order in which every dependency precedes its dependents", () => {
    const nodes = [
      node("t5", "t3", "t4"),
      node("t1"),
      node("t4", "t2"),
      node("t3", "t1"),
      node("t2", "t1"),
      node("t6"),
    ];
    const graph = buildWaveDependencyGraph(nodes);
    const position = new Map(graph.order.map((id, i) => [id, i]));
    for (const edge of graph.edges) {
      expect(position.get(edge.dependency)).toBeLessThan(position.get(edge.dependent) as number);
    }
    expect(graph.order).toHaveLength(nodes.length);
  });

  it("does not depend on input order", () => {
    const nodes = [
      node("a"),
      node("b", "a"),
      node("c", "a", "b"),
      node("d", "c"),
      node("x", "y"),
      node("y", "x"),
      node("z", "missing"),
    ];
    const expected = buildWaveDependencyGraph(nodes);
    const reversed = buildWaveDependencyGraph(
      [...nodes].reverse().map((n) => ({ id: n.id, depends_on: [...(n.depends_on ?? [])].reverse() })),
    );
    expect(reversed).toEqual(expected);
  });

  it("de-duplicates repeated dependencies", () => {
    const graph = buildWaveDependencyGraph([node("a"), node("b", "a", "a", "a")]);
    expect(graph.edges).toEqual([{ dependency: "a", dependent: "b" }]);
    expect(graph.dependencies.b).toEqual(["a"]);
    expect(graph.dependents.a).toEqual(["b"]);
  });

  it("reports unknown dependencies and otherwise ignores them", () => {
    const graph = buildWaveDependencyGraph([node("b", "zeta", "a"), node("a", "alpha")]);
    expect(graph.missingDependencies).toEqual([
      { id: "a", dependsOn: "alpha" },
      { id: "b", dependsOn: "zeta" },
    ]);
    expect(graph.waves).toEqual([["a"], ["b"]]);
    expect(graph.blocked).toEqual([]);
    expect(graph.hasCycle).toBe(false);
  });

  it("treats an empty depends_on like a missing one", () => {
    const graph = buildWaveDependencyGraph([{ id: "a", depends_on: [] }, { id: "b" }]);
    expect(graph.waves).toEqual([["a", "b"]]);
  });

  it("detects a self-dependency as a cycle", () => {
    const graph = buildWaveDependencyGraph([node("a", "a"), node("b")]);
    expect(graph.hasCycle).toBe(true);
    expect(graph.cycles).toEqual([["a"]]);
    expect(graph.blocked).toEqual(["a"]);
    expect(graph.waves).toEqual([["b"]]);
  });

  it("detects a two-item cycle and blocks its dependents", () => {
    const graph = buildWaveDependencyGraph([
      node("root"),
      node("a", "b", "root"),
      node("b", "a"),
      node("c", "a"),
    ]);
    expect(graph.cycles).toEqual([["a", "b"]]);
    expect(graph.blocked).toEqual(["a", "b", "c"]);
    expect(graph.waves).toEqual([["root"]]);
    expect(graph.order).toEqual(["root"]);
  });

  it("reports several independent cycles sorted by their first id", () => {
    const graph = buildWaveDependencyGraph([
      node("z", "y"),
      node("y", "x"),
      node("x", "z"),
      node("c", "b"),
      node("b", "c"),
      node("free"),
    ]);
    expect(graph.cycles).toEqual([
      ["b", "c"],
      ["x", "y", "z"],
    ]);
    expect(graph.blocked).toEqual(["b", "c", "x", "y", "z"]);
    expect(graph.order).toEqual(["free"]);
  });

  it("groups overlapping cycles into one component", () => {
    const graph = buildWaveDependencyGraph([node("a", "b"), node("b", "a", "c"), node("c", "a")]);
    expect(graph.cycles).toEqual([["a", "b", "c"]]);
    expect(graph.waves).toEqual([]);
  });

  it("handles a long chain without overflowing", () => {
    const count = 2000;
    const nodes: WaveDependencyNode[] = [];
    for (let i = 0; i < count; i++) {
      const id = `n${String(i).padStart(5, "0")}`;
      nodes.push(i === 0 ? node(id) : node(id, `n${String(i - 1).padStart(5, "0")}`));
    }
    const graph = buildWaveDependencyGraph(nodes);
    expect(graph.waves).toHaveLength(count);
    expect(graph.order[count - 1]).toBe("n01999");
    expect(graph.hasCycle).toBe(false);
  });

  it("does not mutate its input", () => {
    const nodes = [node("b", "c", "a"), node("a"), node("c")];
    const snapshot = JSON.parse(JSON.stringify(nodes));
    buildWaveDependencyGraph(nodes);
    expect(nodes).toEqual(snapshot);
  });

  it("throws on duplicate ids", () => {
    expect(() => buildWaveDependencyGraph([node("a"), node("a")])).toThrow(
      "Duplicate node id: a",
    );
  });

  it("throws on blank ids", () => {
    expect(() => buildWaveDependencyGraph([node("  ")])).toThrow("Empty node id");
  });
});
