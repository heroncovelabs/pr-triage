import { describe, expect, it } from "vitest";
import {
  optimizeMergeQueueBatches,
  type MergeQueueBatch,
  type MergeQueueEntry,
} from "../src/merge_queue_batch_optimizer.js";

function ids(batches: MergeQueueBatch[]): string[][] {
  return batches.map((batch) => batch.ids);
}

describe("optimizeMergeQueueBatches", () => {
  describe("happy paths", () => {
    it("returns no batches for an empty queue", () => {
      expect(optimizeMergeQueueBatches([])).toEqual([]);
    });

    it("puts every independent entry in one batch when there are no limits", () => {
      const batches = optimizeMergeQueueBatches([{ id: "a" }, { id: "b" }, { id: "c" }]);
      expect(batches).toEqual([{ index: 0, ids: ["a", "b", "c"], size: 3, weight: 3 }]);
    });

    it("splits independent entries by maxBatchSize in queue order", () => {
      const queue = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
      const batches = optimizeMergeQueueBatches(queue, { maxBatchSize: 2 });
      expect(ids(batches)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
      expect(batches.map((batch) => batch.index)).toEqual([0, 1, 2]);
      expect(batches.map((batch) => batch.size)).toEqual([2, 2, 1]);
    });

    it("keeps explicitly conflicting entries in separate batches", () => {
      const batches = optimizeMergeQueueBatches([
        { id: "a", conflictsWith: ["b"] },
        { id: "b" },
        { id: "c" },
        { id: "d" },
      ]);
      expect(ids(batches)).toEqual([["a", "c", "d"], ["b"]]);
    });

    it("treats a one-sided conflict declaration as symmetric", () => {
      const declaredByLater = optimizeMergeQueueBatches([
        { id: "a" },
        { id: "b", conflictsWith: ["a"] },
      ]);
      expect(ids(declaredByLater)).toEqual([["a"], ["b"]]);
    });

    it("treats entries touching the same path as conflicting", () => {
      const batches = optimizeMergeQueueBatches([
        { id: "a", paths: ["src/x.ts", "src/y.ts"] },
        { id: "b", paths: ["src/y.ts"] },
        { id: "c", paths: ["src/z.ts"] },
      ]);
      expect(ids(batches)).toEqual([["a", "c"], ["b"]]);
    });

    it("needs one batch per entry for a fully conflicting triangle", () => {
      const batches = optimizeMergeQueueBatches([
        { id: "a", conflictsWith: ["b", "c"] },
        { id: "b", conflictsWith: ["c"] },
        { id: "c" },
      ]);
      expect(ids(batches)).toEqual([["a"], ["b"], ["c"]]);
    });

    it("respects maxBatchWeight and sums batch weights", () => {
      const batches = optimizeMergeQueueBatches(
        [
          { id: "a", weight: 3 },
          { id: "b", weight: 3 },
          { id: "c", weight: 2 },
          { id: "d", weight: 2 },
        ],
        { maxBatchWeight: 5 },
      );
      expect(batches).toEqual([
        { index: 0, ids: ["a", "c"], size: 2, weight: 5 },
        { index: 1, ids: ["b", "d"], size: 2, weight: 5 },
      ]);
    });

    it("packs heaviest entries first to use fewer batches than queue-order first fit", () => {
      // Queue-order first fit would give [a, b], [c], [d]: three batches.
      const batches = optimizeMergeQueueBatches(
        [
          { id: "a", weight: 2 },
          { id: "b", weight: 2 },
          { id: "c", weight: 8 },
          { id: "d", weight: 8 },
        ],
        { maxBatchWeight: 10 },
      );
      expect(ids(batches)).toEqual([["a", "c"], ["b", "d"]]);
      expect(batches.map((batch) => batch.weight)).toEqual([10, 10]);
    });

    it("places the most-conflicted entries first", () => {
      // "hub" conflicts with every spoke, so the spokes share the second batch.
      const batches = optimizeMergeQueueBatches([
        { id: "s1" },
        { id: "s2" },
        { id: "hub", conflictsWith: ["s1", "s2", "s3"] },
        { id: "s3" },
      ]);
      expect(ids(batches)).toEqual([["hub"], ["s1", "s2", "s3"]]);
    });

    it("combines conflicts with size and weight limits", () => {
      const batches = optimizeMergeQueueBatches(
        [
          { id: "a", paths: ["lib/core.ts"], weight: 2 },
          { id: "b", paths: ["lib/core.ts"] },
          { id: "c" },
          { id: "d" },
          { id: "e", weight: 3 },
        ],
        { maxBatchSize: 2, maxBatchWeight: 4 },
      );
      expect(ids(batches)).toEqual([["a", "c"], ["b", "e"], ["d"]]);
      expect(batches.map((batch) => batch.weight)).toEqual([3, 4, 1]);
    });
  });

  describe("edge cases", () => {
    it("ignores unknown conflict ids and self conflicts", () => {
      const batches = optimizeMergeQueueBatches([
        { id: "a", conflictsWith: ["a", "merged-already"] },
        { id: "b", conflictsWith: [] },
      ]);
      expect(ids(batches)).toEqual([["a", "b"]]);
    });

    it("allows an entry exactly as heavy as maxBatchWeight", () => {
      const batches = optimizeMergeQueueBatches(
        [{ id: "a", weight: 4 }, { id: "b", weight: 1 }],
        { maxBatchWeight: 4 },
      );
      expect(ids(batches)).toEqual([["a"], ["b"]]);
    });

    it("handles maxBatchSize of one as a serial queue", () => {
      const batches = optimizeMergeQueueBatches([{ id: "a" }, { id: "b" }], { maxBatchSize: 1 });
      expect(ids(batches)).toEqual([["a"], ["b"]]);
    });

    it("is deterministic and does not mutate its inputs", () => {
      const queue: MergeQueueEntry[] = [
        { id: "a", conflictsWith: ["c"], paths: ["x"] },
        { id: "b", paths: ["x"], weight: 2 },
        { id: "c", weight: 1.5 },
        { id: "d", paths: ["y"] },
      ];
      const options = { maxBatchSize: 2, maxBatchWeight: 3 };
      const snapshot = structuredClone(queue);
      const first = optimizeMergeQueueBatches(queue, options);
      const second = optimizeMergeQueueBatches(queue, options);
      expect(second).toEqual(first);
      expect(queue).toEqual(snapshot);
      expect(options).toEqual({ maxBatchSize: 2, maxBatchWeight: 3 });
    });

    it("never violates conflicts or capacity on a larger queue", () => {
      const queue: MergeQueueEntry[] = Array.from({ length: 30 }, (_, i) => ({
        id: `pr-${i}`,
        paths: [`pkg/${i % 4}`],
        conflictsWith: i % 5 === 0 ? [`pr-${(i + 7) % 30}`] : [],
        weight: (i % 3) + 1,
      }));
      const options = { maxBatchSize: 4, maxBatchWeight: 6 };
      const batches = optimizeMergeQueueBatches(queue, options);
      const byId = new Map(queue.map((entry) => [entry.id, entry]));

      expect(batches.flatMap((batch) => batch.ids).sort()).toEqual(
        queue.map((entry) => entry.id).sort(),
      );
      for (const batch of batches) {
        expect(batch.size).toBeLessThanOrEqual(options.maxBatchSize);
        expect(batch.weight).toBeLessThanOrEqual(options.maxBatchWeight);
        const members = batch.ids.map((id) => byId.get(id) as MergeQueueEntry);
        const paths = members.flatMap((entry) => entry.paths ?? []);
        expect(new Set(paths).size).toBe(paths.length);
        for (const member of members) {
          for (const other of member.conflictsWith ?? []) {
            expect(batch.ids).not.toContain(other);
          }
        }
      }
    });
  });

  describe("validation", () => {
    it("rejects a non-array queue and malformed entries", () => {
      expect(() => optimizeMergeQueueBatches(null as never)).toThrow(TypeError);
      expect(() => optimizeMergeQueueBatches([null as never])).toThrow(TypeError);
      expect(() => optimizeMergeQueueBatches([{ id: "" }])).toThrow(TypeError);
      expect(() =>
        optimizeMergeQueueBatches([{ id: "a", conflictsWith: "b" as never }]),
      ).toThrow(TypeError);
      expect(() => optimizeMergeQueueBatches([{ id: "a", paths: [1] as never }])).toThrow(
        TypeError,
      );
    });

    it("rejects duplicate ids", () => {
      expect(() => optimizeMergeQueueBatches([{ id: "a" }, { id: "a" }])).toThrow(
        'Duplicate entry id: "a"',
      );
    });

    it("rejects invalid weights", () => {
      for (const weight of [0, -1, Number.NaN, Infinity]) {
        expect(() => optimizeMergeQueueBatches([{ id: "a", weight }])).toThrow(RangeError);
      }
    });

    it("rejects invalid options", () => {
      expect(() => optimizeMergeQueueBatches([], null as never)).toThrow(TypeError);
      for (const maxBatchSize of [0, 1.5, -2]) {
        expect(() => optimizeMergeQueueBatches([], { maxBatchSize })).toThrow(RangeError);
      }
      for (const maxBatchWeight of [0, -1, Infinity]) {
        expect(() => optimizeMergeQueueBatches([], { maxBatchWeight })).toThrow(RangeError);
      }
    });

    it("rejects an entry heavier than maxBatchWeight", () => {
      expect(() =>
        optimizeMergeQueueBatches([{ id: "big", weight: 5 }], { maxBatchWeight: 4 }),
      ).toThrow('Entry "big" weight 5 exceeds maxBatchWeight 4');
    });
  });
});
