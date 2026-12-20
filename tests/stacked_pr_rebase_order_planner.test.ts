import { describe, expect, it } from "vitest";
import {
  buildStackedPrRebaseOrderPlannerTool,
  planStackedPrRebaseOrder,
  type StackedPr,
} from "../src/stacked_pr_rebase_order_planner.js";

describe("planStackedPrRebaseOrder", () => {
  it("returns an empty plan for an empty stack", () => {
    expect(planStackedPrRebaseOrder([])).toEqual({
      order: [],
      steps: [],
      roots: [],
      leaves: [],
      height: 0,
    });
  });

  it("plans a single pull request onto the trunk", () => {
    const plan = planStackedPrRebaseOrder([{ id: "pr-1" }]);
    expect(plan.steps).toEqual([{ position: 1, id: "pr-1", rebaseOnto: null, depth: 0 }]);
    expect(plan.roots).toEqual(["pr-1"]);
    expect(plan.leaves).toEqual(["pr-1"]);
    expect(plan.height).toBe(1);
  });

  it("orders a linear stack bottom-up regardless of input order", () => {
    const plan = planStackedPrRebaseOrder([
      { id: "c", parent: "b" },
      { id: "a", parent: null },
      { id: "b", parent: "a" },
    ]);
    expect(plan.order).toEqual(["a", "b", "c"]);
    expect(plan.steps).toEqual([
      { position: 1, id: "a", rebaseOnto: null, depth: 0 },
      { position: 2, id: "b", rebaseOnto: "a", depth: 1 },
      { position: 3, id: "c", rebaseOnto: "b", depth: 2 },
    ]);
    expect(plan.roots).toEqual(["a"]);
    expect(plan.leaves).toEqual(["c"]);
    expect(plan.height).toBe(3);
  });

  it("breaks ties between ready pull requests by id", () => {
    const plan = planStackedPrRebaseOrder([
      { id: "z-root" },
      { id: "m", parent: "a-root" },
      { id: "a-root" },
      { id: "b", parent: "a-root" },
      { id: "y", parent: "z-root" },
    ]);
    // a-root unlocks b and m, which sort before z-root; y has to wait for z-root.
    expect(plan.order).toEqual(["a-root", "b", "m", "z-root", "y"]);
    expect(plan.roots).toEqual(["a-root", "z-root"]);
    expect(plan.leaves).toEqual(["b", "m", "y"]);
    expect(plan.height).toBe(2);
  });

  it("always places every child after its parent in a branching stack", () => {
    const stack: StackedPr[] = [
      { id: "base" },
      { id: "api", parent: "base" },
      { id: "ui", parent: "base" },
      { id: "api-tests", parent: "api" },
      { id: "ui-polish", parent: "ui" },
      { id: "docs", parent: "api-tests" },
    ];
    const plan = planStackedPrRebaseOrder(stack);
    const position = new Map(plan.steps.map((step) => [step.id, step.position]));
    for (const pr of stack) {
      if (pr.parent) {
        expect(position.get(pr.parent)!).toBeLessThan(position.get(pr.id)!);
      }
    }
    expect(plan.order).toEqual(["base", "api", "api-tests", "docs", "ui", "ui-polish"]);
    expect(plan.steps.find((step) => step.id === "docs")).toMatchObject({
      rebaseOnto: "api-tests",
      depth: 3,
    });
    expect(plan.height).toBe(4);
  });

  it("is deterministic across input permutations and does not mutate the input", () => {
    const stack: StackedPr[] = [
      { id: "3", parent: "2" },
      { id: "1" },
      { id: "2", parent: "1" },
      { id: "10", parent: "1" },
    ];
    const snapshot = JSON.parse(JSON.stringify(stack));
    const expected = planStackedPrRebaseOrder(stack);
    expect(planStackedPrRebaseOrder([...stack].reverse())).toEqual(expected);
    expect(planStackedPrRebaseOrder([stack[2], stack[0], stack[3], stack[1]])).toEqual(expected);
    // Code-unit ordering: "10" sorts before "2".
    expect(expected.order).toEqual(["1", "10", "2", "3"]);
    expect(stack).toEqual(snapshot);
  });

  it("treats an undefined parent like null", () => {
    const plan = planStackedPrRebaseOrder([{ id: "x", parent: undefined }, { id: "w", parent: null }]);
    expect(plan.order).toEqual(["w", "x"]);
    expect(plan.roots).toEqual(["w", "x"]);
  });

  it("rejects duplicate ids", () => {
    expect(() => planStackedPrRebaseOrder([{ id: "a" }, { id: "a" }])).toThrow(
      'Duplicate pull request id: "a"',
    );
  });

  it("rejects a parent that is not part of the stack", () => {
    expect(() => planStackedPrRebaseOrder([{ id: "a", parent: "ghost" }])).toThrow(
      'Pull request "a" declares unknown parent "ghost"',
    );
  });

  it("rejects a pull request that is its own parent", () => {
    expect(() => planStackedPrRebaseOrder([{ id: "a", parent: "a" }])).toThrow(
      "Dependency cycle among pull requests: a",
    );
  });

  it("rejects cycles and reports every pull request that cannot be planned", () => {
    expect(() =>
      planStackedPrRebaseOrder([
        { id: "ok" },
        { id: "b", parent: "c" },
        { id: "c", parent: "b" },
        { id: "d", parent: "c" },
      ]),
    ).toThrow("Dependency cycle among pull requests: b, c, d");
  });

  it("rejects malformed input", () => {
    expect(() => planStackedPrRebaseOrder("nope" as unknown as StackedPr[])).toThrow(TypeError);
    expect(() => planStackedPrRebaseOrder([null as unknown as StackedPr])).toThrow(
      "stack[0] must be an object",
    );
    expect(() => planStackedPrRebaseOrder([{ id: "" }])).toThrow(
      "stack[0].id must be a non-empty string",
    );
    expect(() => planStackedPrRebaseOrder([{ id: "a", parent: "" }])).toThrow(
      "stack[0].parent must be a non-empty string or null",
    );
    expect(() =>
      planStackedPrRebaseOrder([{ id: "a", parent: 7 as unknown as string }]),
    ).toThrow(TypeError);
  });
});

describe("buildStackedPrRebaseOrderPlannerTool", () => {
  it("exposes a named tool that runs the planner", () => {
    const tool = buildStackedPrRebaseOrderPlannerTool();
    expect(tool.name).toBe("stacked_pr_rebase_order_planner");
    expect(tool.description).toMatch(/bottom-up rebase and merge order/);
    const stack: StackedPr[] = [{ id: "b", parent: "a" }, { id: "a" }];
    expect(tool.run(stack)).toEqual(planStackedPrRebaseOrder(stack));
    expect(tool.run(stack).order).toEqual(["a", "b"]);
  });
});
