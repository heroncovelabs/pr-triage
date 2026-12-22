import { describe, expect, it } from "vitest";
import {
  splitConflictFreeBatches,
  type BatchConflictItem,
} from "../src/conflict_free_batch_splitter.js";

function item(id: string, ...paths: string[]): BatchConflictItem {
  return { id, paths };
}

function ids(batches: BatchConflictItem[][]): string[][] {
  return batches.map((batch) => batch.map((entry) => entry.id));
}

describe("splitConflictFreeBatches", () => {
  it("returns no batches for an empty wave", () => {
    expect(splitConflictFreeBatches([], 3)).toEqual([]);
  });

  it("keeps a single item in a single batch", () => {
    expect(ids(splitConflictFreeBatches([item("a", "src/a.ts")], 5))).toEqual([["a"]]);
  });

  it("puts non-conflicting items together up to the batch limit", () => {
    const items = [item("a", "a.ts"), item("b", "b.ts"), item("c", "c.ts")];
    expect(ids(splitConflictFreeBatches(items, 3))).toEqual([["a", "b", "c"]]);
  });

  it("separates items that share a path", () => {
    const items = [item("a", "shared.ts", "a.ts"), item("b", "shared.ts"), item("c", "c.ts")];
    const batches = ids(splitConflictFreeBatches(items, 10));
    expect(batches).toEqual([["a", "c"], ["b"]]);
  });

  it("never places conflicting items in one batch", () => {
    const items = [
      item("a", "x.ts", "y.ts"),
      item("b", "y.ts", "z.ts"),
      item("c", "z.ts"),
      item("d", "x.ts"),
      item("e", "w.ts"),
      item("f", "w.ts", "x.ts"),
    ];
    const batches = splitConflictFreeBatches(items, 4);
    for (const batch of batches) {
      const seen = new Set<string>();
      for (const entry of batch) {
        for (const path of entry.paths) {
          expect(seen.has(path)).toBe(false);
          seen.add(path);
        }
      }
    }
    expect(batches.flat().map((entry) => entry.id).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("balances batch sizes instead of filling the first batch", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => item(id, `${id}.ts`));
    const batches = ids(splitConflictFreeBatches(items, 3));
    expect(batches).toEqual([["a", "c", "e"], ["b", "d"]]);
  });

  it("splits evenly when the wave fills batches exactly", () => {
    const items = ["a", "b", "c", "d"].map((id) => item(id, `${id}.ts`));
    expect(ids(splitConflictFreeBatches(items, 2))).toEqual([["a", "c"], ["b", "d"]]);
  });

  it("respects a batch size of one", () => {
    const items = [item("b", "b.ts"), item("a", "a.ts")];
    expect(ids(splitConflictFreeBatches(items, 1))).toEqual([["a"], ["b"]]);
  });

  it("opens extra batches when conflicts exceed the size lower bound", () => {
    const items = [item("a", "same.ts"), item("b", "same.ts"), item("c", "same.ts")];
    expect(ids(splitConflictFreeBatches(items, 10))).toEqual([["a"], ["b"], ["c"]]);
  });

  it("places the most conflicted items first", () => {
    const items = [
      item("a", "a.ts"),
      item("hub", "x.ts", "y.ts"),
      item("x", "x.ts"),
      item("y", "y.ts"),
    ];
    expect(ids(splitConflictFreeBatches(items, 10))).toEqual([["a", "hub"], ["x", "y"]]);
  });

  it("is independent of input order", () => {
    const items = [
      item("a", "x.ts", "y.ts"),
      item("b", "y.ts"),
      item("c", "z.ts"),
      item("d", "x.ts", "z.ts"),
      item("e", "e.ts"),
      item("f"),
    ];
    const expected = ids(splitConflictFreeBatches(items, 2));
    const reversed = ids(splitConflictFreeBatches([...items].reverse(), 2));
    const rotated = ids(splitConflictFreeBatches([...items.slice(3), ...items.slice(0, 3)], 2));
    expect(reversed).toEqual(expected);
    expect(rotated).toEqual(expected);
  });

  it("treats items without paths as conflicting with nothing", () => {
    const items = [item("a", "x.ts"), item("b", "x.ts"), item("c"), item("d", "  ")];
    const batches = ids(splitConflictFreeBatches(items, 2));
    expect(batches).toEqual([["a", "c"], ["b", "d"]]);
  });

  it("normalizes paths before comparing them", () => {
    const items = [item("a", "./src/a.ts"), item("b", "src\\a.ts"), item("c", " src//a.ts ")];
    expect(ids(splitConflictFreeBatches(items, 5))).toEqual([["a"], ["b"], ["c"]]);
  });

  it("returns the original item objects", () => {
    const a = item("a", "a.ts");
    const [[first]] = splitConflictFreeBatches([a], 1);
    expect(first).toBe(a);
  });

  it("does not mutate its input", () => {
    const items = [item("b", "x.ts"), item("a", "x.ts")];
    const snapshot = JSON.parse(JSON.stringify(items));
    splitConflictFreeBatches(items, 1);
    expect(items).toEqual(snapshot);
  });

  it("throws on duplicate ids", () => {
    expect(() => splitConflictFreeBatches([item("a", "a.ts"), item("a", "b.ts")], 2)).toThrow(
      "Duplicate item id: a",
    );
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws on invalid maxBatchSize %s",
    (size) => {
      expect(() => splitConflictFreeBatches([item("a", "a.ts")], size)).toThrow(
        "maxBatchSize must be a positive integer",
      );
    },
  );
});
