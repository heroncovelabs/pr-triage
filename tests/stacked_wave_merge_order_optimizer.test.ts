import { describe, expect, it } from "vitest";
import { orderMerges, type WavePr } from "../src/stacked_wave_merge_order_optimizer.js";

function pr(id: string, wave: number, ...files: string[]): WavePr {
  return { id, wave, files };
}

describe("orderMerges", () => {
  it("returns an empty, auto-mergeable plan for no PRs", () => {
    expect(orderMerges([])).toEqual({ ordered: [], conflicts: [], canAutoMerge: true });
  });

  it("orders by ascending wave, then ascending id", () => {
    const plan = orderMerges([pr("c", 1, "x"), pr("b", 0, "y"), pr("a", 1, "z"), pr("d", 0, "w")]);
    expect(plan.ordered).toEqual(["b", "d", "a", "c"]);
  });

  it("keeps each PR in its assigned wave even when ids sort the other way", () => {
    const plan = orderMerges([pr("a", 2), pr("z", 0), pr("m", 1)]);
    expect(plan.ordered).toEqual(["z", "m", "a"]);
  });

  it("detects PRs sharing a file within the same wave as sorted pairs", () => {
    const plan = orderMerges([pr("b", 0, "src/x.ts"), pr("a", 0, "src/y.ts", "src/x.ts"), pr("c", 0, "src/z.ts")]);
    expect(plan.conflicts).toEqual([["a", "b"]]);
    expect(plan.canAutoMerge).toBe(false);
  });

  it("does not report PRs sharing a file across different waves", () => {
    const plan = orderMerges([pr("a", 0, "src/x.ts"), pr("b", 1, "src/x.ts")]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.canAutoMerge).toBe(true);
  });

  it("reports each conflicting pair once, sorted across waves", () => {
    const plan = orderMerges([
      pr("y", 0, "f1", "f2"),
      pr("z", 0, "f1", "f2"),
      pr("a", 1, "f3"),
      pr("c", 1, "f3"),
      pr("b", 1, "f3"),
    ]);
    expect(plan.conflicts).toEqual([
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
      ["y", "z"],
    ]);
  });

  it("allows auto-merge when same-wave PRs touch disjoint files", () => {
    const plan = orderMerges([pr("a", 0, "a.ts"), pr("b", 0, "b.ts"), pr("c", 0)]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.canAutoMerge).toBe(true);
  });

  it("is deterministic regardless of input order and does not mutate input", () => {
    const prs = [pr("c", 1, "x"), pr("a", 0, "x"), pr("b", 0, "x"), pr("d", 1, "x")];
    const snapshot = structuredClone(prs);
    const first = orderMerges(prs);
    const second = orderMerges([...prs].reverse());
    expect(second).toEqual(first);
    expect(orderMerges(prs)).toEqual(first);
    expect(first).toEqual({
      ordered: ["a", "b", "c", "d"],
      conflicts: [
        ["a", "b"],
        ["c", "d"],
      ],
      canAutoMerge: false,
    });
    expect(prs).toEqual(snapshot);
  });

  it("rejects empty and duplicate ids", () => {
    expect(() => orderMerges([pr("", 0)])).toThrow("must not be empty");
    expect(() => orderMerges([pr("a", 0), pr("a", 1)])).toThrow("Duplicate pull request id: a");
  });

  it("rejects negative, fractional and non-finite waves", () => {
    expect(() => orderMerges([pr("a", -1)])).toThrow("Invalid wave for a: -1");
    expect(() => orderMerges([pr("a", 0.5)])).toThrow("Invalid wave");
    expect(() => orderMerges([pr("a", Number.NaN)])).toThrow("Invalid wave");
  });
});
