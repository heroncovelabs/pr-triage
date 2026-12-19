import { describe, expect, it } from "vitest";
import {
  DEFAULT_STAGES,
  simulateMergeTrainBatch,
  type BatchSimulationOptions,
  type BatchSimulationResult,
  type ItemSimulationResult,
  type MergeTrainItem,
  type MergeTrainStage,
  type TimelineEvent,
} from "../src/merge_train_batch_simulator.js";

function byId(result: BatchSimulationResult): Record<string, ItemSimulationResult> {
  return Object.fromEntries(result.items.map((item) => [item.id, item]));
}

function events(result: BatchSimulationResult): string[] {
  return result.timeline.map((event) => `${event.timeMs} ${event.kind} ${event.id}@${event.stage}`);
}

const THREE_STAGES: MergeTrainStage[] = [
  { name: "lint", durationMs: 100, concurrency: 2 },
  { name: "build", durationMs: 300, concurrency: 1 },
  { name: "test", durationMs: 500, concurrency: 2 },
];

describe("simulateMergeTrainBatch", () => {
  describe("empty batches and defaults", () => {
    it("returns an all-zero result for an empty batch", () => {
      expect(simulateMergeTrainBatch([])).toEqual({
        completionOrder: [],
        items: [],
        completions: [],
        timeline: [],
        batchSize: 0,
        completedCount: 0,
        startMs: 0,
        endMs: 0,
        makespanMs: 0,
        totalWaitMs: 0,
        averageWaitMs: 0,
        maxWaitMs: 0,
        totalProcessingMs: 0,
      });
    });

    it("returns an all-zero result for an empty batch even with stages configured", () => {
      const result = simulateMergeTrainBatch([], { stages: THREE_STAGES });
      expect(result.batchSize).toBe(0);
      expect(result.completionOrder).toEqual([]);
      expect(result.completions).toEqual([]);
      expect(result.timeline).toEqual([]);
      expect(result.makespanMs).toBe(0);
      expect(result.averageWaitMs).toBe(0);
    });

    it("exports a default single serial CI stage of 1000 ms", () => {
      expect(DEFAULT_STAGES).toEqual([{ name: "ci", durationMs: 1000, concurrency: 1 }]);
    });

    it("uses the default stage when no options are given", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }]);
      const items = byId(result);
      expect(result.completionOrder).toEqual(["a", "b"]);
      expect(items.a.startMs).toBe(0);
      expect(items.a.completionMs).toBe(1000);
      expect(items.a.waitMs).toBe(0);
      expect(items.b.startMs).toBe(1000);
      expect(items.b.completionMs).toBe(2000);
      expect(items.b.waitMs).toBe(1000);
      expect(events(result)).toEqual([
        "0 start a@ci",
        "1000 complete a@ci",
        "1000 start b@ci",
        "2000 complete b@ci",
      ]);
    });

    it("treats an empty stage list as no work: nothing runs and every item is unmerged", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b", arrivalMs: 50 }], { stages: [] });
      expect(result.completionOrder).toEqual([]);
      expect(result.completions).toEqual([]);
      expect(result.timeline).toEqual([]);
      expect(result.completedCount).toBe(0);
      expect(result.batchSize).toBe(2);
      expect(result.startMs).toBe(0);
      expect(result.endMs).toBe(0);
      expect(result.makespanMs).toBe(0);
      expect(result.items).toEqual([
        { id: "a", arrivalMs: 0, startMs: 0, completionMs: null, waitMs: 0, processingMs: 0, turnaroundMs: null, merged: false },
        { id: "b", arrivalMs: 50, startMs: 0, completionMs: null, waitMs: 0, processingMs: 0, turnaroundMs: null, merged: false },
      ]);
    });
  });

  describe("single stage", () => {
    it("simulates one item through the default stage", () => {
      const result = simulateMergeTrainBatch([{ id: "solo" }]);
      expect(result.items).toEqual([
        { id: "solo", arrivalMs: 0, startMs: 0, completionMs: 1000, waitMs: 0, processingMs: 1000, turnaroundMs: 1000, merged: true },
      ]);
      expect(result.completionOrder).toEqual(["solo"]);
      expect(result.completions).toEqual([{ id: "solo", stage: "ci", timeMs: 1000, position: 1 }]);
      expect(result.batchSize).toBe(1);
      expect(result.completedCount).toBe(1);
      expect(result.startMs).toBe(0);
      expect(result.endMs).toBe(1000);
      expect(result.makespanMs).toBe(1000);
      expect(result.totalWaitMs).toBe(0);
      expect(result.averageWaitMs).toBe(0);
      expect(result.maxWaitMs).toBe(0);
      expect(result.totalProcessingMs).toBe(1000);
    });

    it("queues items first-in-first-out behind a single serial runner", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b" }, { id: "c" }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      expect(result.completionOrder).toEqual(["a", "b", "c"]);
      expect(result.items).toEqual([
        { id: "a", arrivalMs: 0, startMs: 0, completionMs: 100, waitMs: 0, processingMs: 100, turnaroundMs: 100, merged: true },
        { id: "b", arrivalMs: 0, startMs: 100, completionMs: 200, waitMs: 100, processingMs: 100, turnaroundMs: 200, merged: true },
        { id: "c", arrivalMs: 0, startMs: 200, completionMs: 300, waitMs: 200, processingMs: 100, turnaroundMs: 300, merged: true },
      ]);
      expect(result.totalWaitMs).toBe(300);
      expect(result.averageWaitMs).toBe(100);
      expect(result.maxWaitMs).toBe(200);
      expect(result.totalProcessingMs).toBe(300);
      expect(result.makespanMs).toBe(300);
      expect(result.completions.map((completion) => completion.position)).toEqual([1, 2, 3]);
    });

    it("runs up to `concurrency` items in parallel", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
        { stages: [{ name: "ci", durationMs: 100, concurrency: 2 }] },
      );
      const items = byId(result);
      expect([items.a.startMs, items.b.startMs, items.c.startMs, items.d.startMs]).toEqual([0, 0, 100, 100]);
      expect(items.a.completionMs).toBe(100);
      expect(items.b.completionMs).toBe(100);
      expect(items.c.completionMs).toBe(200);
      expect(items.d.completionMs).toBe(200);
      expect([items.a.waitMs, items.b.waitMs, items.c.waitMs, items.d.waitMs]).toEqual([0, 0, 100, 100]);
      // Same-time completions are listed in arrival order.
      expect(result.completionOrder).toEqual(["a", "b", "c", "d"]);
      expect(result.completions.map((completion) => `${completion.timeMs} ${completion.id}`)).toEqual([
        "100 a",
        "100 b",
        "200 c",
        "200 d",
      ]);
    });

    it("runs everything at once when concurrency covers the whole batch", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b" }, { id: "c" }],
        { stages: [{ name: "ci", durationMs: 50, concurrency: 10 }] },
      );
      expect(result.items.every((item) => item.startMs === 0 && item.waitMs === 0)).toBe(true);
      expect(result.items.every((item) => item.completionMs === 50)).toBe(true);
      expect(result.completionOrder).toEqual(["a", "b", "c"]);
      expect(result.makespanMs).toBe(50);
      expect(result.totalWaitMs).toBe(0);
    });

    it("keeps first-arrived order regardless of input order", () => {
      const batch: MergeTrainItem[] = [
        { id: "late", arrivalMs: 200 },
        { id: "early", arrivalMs: 0 },
        { id: "middle", arrivalMs: 100 },
      ];
      const result = simulateMergeTrainBatch(batch, { stages: [{ name: "ci", durationMs: 100 }] });
      expect(result.completionOrder).toEqual(["early", "middle", "late"]);
      expect(result.items.map((item) => item.id)).toEqual(["early", "late", "middle"]);
      expect(byId(result).middle.waitMs).toBe(0);
      expect(byId(result).late.waitMs).toBe(0);
    });

    it("breaks same-instant arrival ties by input order", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "z" }, { id: "a" }, { id: "m" }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      expect(result.completionOrder).toEqual(["z", "a", "m"]);
      expect(result.completions.map((completion) => completion.position)).toEqual([1, 2, 3]);
    });
  });

  describe("arrivals and waiting", () => {
    it("does not make an item wait for a runner that was free before it arrived", () => {
      const result = simulateMergeTrainBatch(
        [
          { id: "a", arrivalMs: 0 },
          { id: "b", arrivalMs: 1000 },
        ],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      const items = byId(result);
      expect(items.b.startMs).toBe(1000);
      expect(items.b.completionMs).toBe(1100);
      expect(items.b.waitMs).toBe(0);
      expect(items.b.turnaroundMs).toBe(100);
      expect(result.endMs).toBe(1100);
      expect(result.makespanMs).toBe(1100);
    });

    it("starts the clock at the earliest arrival", () => {
      const result = simulateMergeTrainBatch(
        [
          { id: "b", arrivalMs: 30 },
          { id: "a", arrivalMs: 10 },
        ],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      expect(result.startMs).toBe(10);
      expect(result.endMs).toBe(210);
      expect(result.makespanMs).toBe(200);
      const items = byId(result);
      expect(items.a).toMatchObject({ startMs: 10, completionMs: 110, waitMs: 0, turnaroundMs: 100 });
      expect(items.b).toMatchObject({ startMs: 110, completionMs: 210, waitMs: 80, turnaroundMs: 180 });
    });

    it("charges each late arrival only for the time it actually waited", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b", arrivalMs: 30 }, { id: "c", arrivalMs: 60 }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      const items = byId(result);
      expect(items.b).toMatchObject({ arrivalMs: 30, startMs: 100, waitMs: 70, completionMs: 200, turnaroundMs: 170 });
      expect(items.c).toMatchObject({ arrivalMs: 60, startMs: 200, waitMs: 140, completionMs: 300, turnaroundMs: 240 });
      expect(result.totalWaitMs).toBe(210);
      expect(result.averageWaitMs).toBe(70);
      expect(result.maxWaitMs).toBe(140);
    });

    it("fills a runner freed at the same instant an item arrives", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b", arrivalMs: 100 }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      expect(result.completionOrder).toEqual(["a", "b"]);
      expect(byId(result).b).toMatchObject({ startMs: 100, waitMs: 0, completionMs: 200 });
      expect(events(result)).toEqual([
        "0 start a@ci",
        "100 complete a@ci",
        "100 start b@ci",
        "200 complete b@ci",
      ]);
    });

    it("joins the back of the queue when it arrives while another item already waits", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b" }, { id: "c", arrivalMs: 50 }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      const items = byId(result);
      expect(items.b.startMs).toBe(100);
      expect(items.c.startMs).toBe(200);
      expect(items.c.waitMs).toBe(150);
      expect(result.completionOrder).toEqual(["a", "b", "c"]);
    });

    it("handles the same arrival time listed out of order", () => {
      const result = simulateMergeTrainBatch(
        [
          { id: "c", arrivalMs: 40 },
          { id: "a", arrivalMs: 40 },
          { id: "b", arrivalMs: 0 },
        ],
        { stages: [{ name: "ci", durationMs: 40 }] },
      );
      expect(result.completionOrder).toEqual(["b", "c", "a"]);
      expect(result.startMs).toBe(0);
      expect(result.endMs).toBe(120);
    });

    it("supports fractional millisecond durations and arrivals", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a", arrivalMs: 0.5 }, { id: "b", arrivalMs: 1.25 }],
        { stages: [{ name: "ci", durationMs: 2.5 }] },
      );
      const items = byId(result);
      expect(items.a).toMatchObject({ startMs: 0.5, completionMs: 3, waitMs: 0, processingMs: 2.5 });
      expect(items.b.startMs).toBe(3);
      expect(items.b.waitMs).toBeCloseTo(1.75, 10);
      expect(items.b.completionMs).toBe(5.5);
      expect(result.startMs).toBe(0.5);
      expect(result.endMs).toBe(5.5);
      expect(result.makespanMs).toBe(5);
    });
  });

  describe("multi-stage pipelines", () => {
    it("runs a batch through lint, build and test in order", () => {
      const batch: MergeTrainItem[] = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }];
      const result = simulateMergeTrainBatch(batch, { stages: THREE_STAGES });

      expect(result.items).toEqual([
        { id: "a", arrivalMs: 0, startMs: 0, completionMs: 900, waitMs: 0, processingMs: 900, turnaroundMs: 900, merged: true },
        { id: "b", arrivalMs: 0, startMs: 0, completionMs: 1200, waitMs: 300, processingMs: 900, turnaroundMs: 1200, merged: true },
        { id: "c", arrivalMs: 0, startMs: 100, completionMs: 1500, waitMs: 600, processingMs: 900, turnaroundMs: 1500, merged: true },
        { id: "d", arrivalMs: 0, startMs: 100, completionMs: 1800, waitMs: 900, processingMs: 900, turnaroundMs: 1800, merged: true },
        { id: "e", arrivalMs: 0, startMs: 200, completionMs: 2100, waitMs: 1200, processingMs: 900, turnaroundMs: 2100, merged: true },
      ]);
      expect(result.completionOrder).toEqual(["a", "b", "c", "d", "e"]);
      expect(result.completions).toEqual([
        { id: "a", stage: "test", timeMs: 900, position: 1 },
        { id: "b", stage: "test", timeMs: 1200, position: 2 },
        { id: "c", stage: "test", timeMs: 1500, position: 3 },
        { id: "d", stage: "test", timeMs: 1800, position: 4 },
        { id: "e", stage: "test", timeMs: 2100, position: 5 },
      ]);
      expect(result.batchSize).toBe(5);
      expect(result.completedCount).toBe(5);
      expect(result.startMs).toBe(0);
      expect(result.endMs).toBe(2100);
      expect(result.makespanMs).toBe(2100);
      expect(result.totalWaitMs).toBe(3000);
      expect(result.averageWaitMs).toBe(600);
      expect(result.maxWaitMs).toBe(1200);
      expect(result.totalProcessingMs).toBe(4500);
    });

    it("produces the exact timeline for the three-stage batch", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }], {
        stages: THREE_STAGES,
      });
      expect(events(result)).toEqual([
        "0 start a@lint",
        "0 start b@lint",
        "100 complete a@lint",
        "100 start a@build",
        "100 start c@lint",
        "100 complete b@lint",
        "100 start d@lint",
        "200 complete c@lint",
        "200 start e@lint",
        "200 complete d@lint",
        "300 complete e@lint",
        "400 complete a@build",
        "400 start a@test",
        "400 start b@build",
        "700 complete b@build",
        "700 start b@test",
        "700 start c@build",
        "900 complete a@test",
        "1000 complete c@build",
        "1000 start c@test",
        "1000 start d@build",
        "1200 complete b@test",
        "1300 complete d@build",
        "1300 start d@test",
        "1300 start e@build",
        "1500 complete c@test",
        "1600 complete e@build",
        "1600 start e@test",
        "1800 complete d@test",
        "2100 complete e@test",
      ]);
    });

    it("keeps timeline events in non-decreasing time order", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b", arrivalMs: 25 }, { id: "c" }, { id: "d", arrivalMs: 175 }],
        { stages: THREE_STAGES },
      );
      const times = result.timeline.map((event) => event.timeMs);
      expect(times).toEqual([...times].sort((x, y) => x - y));
      expect(result.timeline.length).toBe(result.completionOrder.length * THREE_STAGES.length * 2);
    });

    it("records exactly one start and one complete event per item and stage", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }, { id: "c" }], { stages: THREE_STAGES });
      for (const item of result.items) {
        for (const stage of THREE_STAGES) {
          const matching = result.timeline.filter((event) => event.id === item.id && event.stage === stage.name);
          expect(matching.map((event) => event.kind)).toEqual(["start", "complete"]);
          expect(matching[1].timeMs - matching[0].timeMs).toBe(stage.durationMs);
        }
      }
    });

    it("waits for the slowest stage to finish before completing the item", () => {
      const result = simulateMergeTrainBatch([{ id: "solo" }], {
        stages: [
          { name: "fast", durationMs: 10 },
          { name: "slow", durationMs: 500 },
          { name: "quick", durationMs: 5 },
        ],
      });
      const [item] = result.items;
      expect(item.startMs).toBe(0);
      expect(item.completionMs).toBe(515);
      expect(item.processingMs).toBe(515);
      expect(item.waitMs).toBe(0);
      expect(result.completions).toEqual([{ id: "solo", stage: "quick", timeMs: 515, position: 1 }]);
    });

    it("adds up the waits an item spends in different stage queues", () => {
      // a occupies every stage; b follows one stage behind on its own.
      const stages: MergeTrainStage[] = [
        { name: "s1", durationMs: 100 },
        { name: "s2", durationMs: 300 },
        { name: "s3", durationMs: 100 },
      ];
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }], { stages });
      const items = byId(result);
      // b waits 100 ms for s1, finishes it at 200 and waits 200 ms for s2
      // (a holds it until 400). b finishes s2 at 700, when a already freed
      // s3, so its s3 wait is zero. Added up: 100 + 200 + 0 = 300 ms.
      expect(items.a).toMatchObject({ startMs: 0, completionMs: 500, waitMs: 0 });
      expect(items.b).toMatchObject({ startMs: 100, completionMs: 800, waitMs: 300 });
      expect(items.b.waitMs + items.b.processingMs).toBe(items.b.turnaroundMs);
    });

    it("adds up waits in two different stage queues", () => {
      // b waits 100 ms for the first stage and another 320 ms for the second,
      // which a holds for 320 ms before handing it on.
      const stages: MergeTrainStage[] = [
        { name: "s1", durationMs: 100 },
        { name: "s2", durationMs: 300 },
        { name: "s3", durationMs: 100 },
      ];
      const result = simulateMergeTrainBatch([{ id: "a", stageDurationsMs: { s2: 320 } }, { id: "b" }], { stages });
      const items = byId(result);
      expect(items.a).toMatchObject({ completionMs: 520, waitMs: 0, processingMs: 520 });
      expect(items.b).toMatchObject({ startMs: 100, waitMs: 320, processingMs: 500, completionMs: 820 });
      expect(items.b.waitMs).toBe(100 + 220);
    });

    it("starts the next stage at the same instant the previous stage finishes", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }], {
        stages: [
          { name: "first", durationMs: 40 },
          { name: "second", durationMs: 60 },
        ],
      });
      expect(events(result)).toEqual([
        "0 start a@first",
        "40 complete a@first",
        "40 start a@second",
        "100 complete a@second",
      ]);
    });

    it("keeps earlier items ahead inside a shared stage", () => {
      // Both items finish lint 10 ms apart and queue for the same test runner,
      // which preserves the order in which they became ready however long the
      // second item would take on its own.
      const result = simulateMergeTrainBatch(
        [{ id: "slow" }, { id: "fast", arrivalMs: 10, stageDurationsMs: { test: 10 } }],
        {
          stages: [
            { name: "lint", durationMs: 10, concurrency: 2 },
            { name: "test", durationMs: 100, concurrency: 1 },
          ],
        },
      );
      const items = byId(result);
      expect(items.slow).toMatchObject({ startMs: 0, completionMs: 110, waitMs: 0, processingMs: 110 });
      expect(items.fast).toMatchObject({ startMs: 10, completionMs: 120, waitMs: 90, processingMs: 20 });
      expect(result.completionOrder).toEqual(["slow", "fast"]);
    });
  });

  describe("per-item stage overrides", () => {
    it("lets an item use a different duration in one stage only", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b", stageDurationsMs: { build: 50 } }],
        {
          stages: [
            { name: "lint", durationMs: 100 },
            { name: "build", durationMs: 300 },
            { name: "test", durationMs: 200 },
          ],
        },
      );
      const items = byId(result);
      expect(items.a.processingMs).toBe(600);
      expect(items.b.processingMs).toBe(350);
      // b finishes lint at the same instant a does and runs its shortened build
      // first, but a started build before b did, so a still leaves build first.
      expect(items.b.waitMs).toBe(450);
      expect(items.a.completionMs).toBe(600);
      expect(items.b.completionMs).toBe(800);
      expect(result.completionOrder).toEqual(["a", "b"]);
      expect(items.b.processingMs).toBeLessThan(items.a.processingMs);
    });

    it("scales the duration of every stage for an item", () => {
      const result = simulateMergeTrainBatch([{ id: "a", stageDurationsMs: { lint: 1, build: 2, test: 3 } }], {
        stages: THREE_STAGES,
      });
      expect(result.items[0].processingMs).toBe(6);
      expect(result.items[0].completionMs).toBe(6);
      expect(result.makespanMs).toBe(6);
    });

    it("ignores overrides for stages that are not in the pipeline", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a", stageDurationsMs: { lint: 10, nonexistent: 9999 } }],
        { stages: [{ name: "lint", durationMs: 100 }] },
      );
      expect(result.items[0].processingMs).toBe(10);
      expect(result.items[0].completionMs).toBe(10);
    });

    it("falls back to the stage duration for stages without an override", () => {
      const result = simulateMergeTrainBatch([{ id: "a", stageDurationsMs: { lint: 10 } }], { stages: THREE_STAGES });
      expect(result.items[0].processingMs).toBe(10 + 300 + 500);
    });

    it("allows an empty override map", () => {
      const result = simulateMergeTrainBatch([{ id: "a", stageDurationsMs: {} }, { id: "b" }], {
        stages: [{ name: "lint", durationMs: 100 }],
      });
      expect(result.items.map((item) => item.processingMs)).toEqual([100, 100]);
    });
  });

  describe("stage order and naming", () => {
    it("treats the stage list as ordered", () => {
      const stages: MergeTrainStage[] = [
        { name: "first", durationMs: 100 },
        { name: "second", durationMs: 100 },
      ];
      const result = simulateMergeTrainBatch([{ id: "a" }], { stages });
      expect(result.timeline.map((event) => `${event.kind} ${event.stage}`)).toEqual([
        "start first",
        "complete first",
        "start second",
        "complete second",
      ]);
    });

    it("accepts arbitrary non-empty stage names", () => {
      const result = simulateMergeTrainBatch([{ id: "a" }], {
        stages: [
          { name: "unit/linux x64", durationMs: 20 },
          { name: "e2e:chromium", durationMs: 30 },
        ],
      });
      expect(result.timeline.map((event) => event.stage)).toContain("unit/linux x64");
      expect(result.timeline.map((event) => event.stage)).toContain("e2e:chromium");
      expect(result.completions[0].stage).toBe("e2e:chromium");
    });

    it("accepts a frozen stage list", () => {
      const stages = Object.freeze([
        Object.freeze({ name: "lint", durationMs: 100, concurrency: 2 }),
        Object.freeze({ name: "test", durationMs: 200, concurrency: 1 }),
      ]);
      const result = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }], { stages });
      // Both pass lint together at 0-100, then queue for the single build
      // runner: a finishes at 300 and b at 500.
      expect(result.endMs).toBe(500);
      expect(result.completionOrder).toEqual(["a", "b"]);
    });

    it("reuses the same stage list for repeated calls", () => {
      const first = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }], { stages: THREE_STAGES });
      const second = simulateMergeTrainBatch([{ id: "a" }, { id: "b" }], { stages: THREE_STAGES });
      expect(second).toEqual(first);
      expect(THREE_STAGES).toHaveLength(3);
      expect(THREE_STAGES[0]).toEqual({ name: "lint", durationMs: 100, concurrency: 2 });
    });
  });

  describe("determinism", () => {
    it("returns identical results for identical inputs", () => {
      const batch: MergeTrainItem[] = [
        { id: "a" },
        { id: "b", arrivalMs: 0 },
        { id: "c", arrivalMs: 30, stageDurationsMs: { build: 80 } },
        { id: "d", arrivalMs: 170 },
      ];
      const run = (): BatchSimulationResult => simulateMergeTrainBatch(batch, { stages: THREE_STAGES });
      const first = run();
      const second = run();
      expect(second).toEqual(first);
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    });

    it("does not depend on the order of items with different arrival times", () => {
      const ordered: MergeTrainItem[] = [{ id: "a", arrivalMs: 0 }, { id: "b", arrivalMs: 50 }, { id: "c", arrivalMs: 100 }];
      const shuffled: MergeTrainItem[] = [ordered[2], ordered[0], ordered[1]];
      const first = simulateMergeTrainBatch(ordered, { stages: THREE_STAGES });
      const second = simulateMergeTrainBatch(shuffled, { stages: THREE_STAGES });
      expect(second).toEqual(first);
    });

    it("produces stable completion order around a timed tie", () => {
      const input: MergeTrainItem[] = [{ id: "pr-2" }, { id: "pr-1" }, { id: "pr-3" }];
      const result = simulateMergeTrainBatch(input, { stages: [{ name: "ci", durationMs: 10, concurrency: 3 }] });
      // Every item finishes at 10; the completion order falls back to input order.
      expect(result.completionOrder).toEqual(["pr-2", "pr-1", "pr-3"]);
      expect(result.completions.map((completion) => completion.position)).toEqual([1, 2, 3]);
      expect(result.items.map((item) => item.id)).toEqual(["pr-1", "pr-2", "pr-3"]);
    });

    it("never consults a clock: the same call yields the same numbers at any time", () => {
      const batch: MergeTrainItem[] = [{ id: "a" }, { id: "b" }];
      const baseline = simulateMergeTrainBatch(batch, { stages: THREE_STAGES });
      const originalNow = Date.now;
      try {
        Date.now = () => {
          throw new Error("clock must not be read");
        };
        expect(simulateMergeTrainBatch(batch, { stages: THREE_STAGES })).toEqual(baseline);
      } finally {
        Date.now = originalNow;
      }
    });
  });

  describe("input immutability", () => {
    it("does not mutate items, their override maps, or the stage list", () => {
      const overrides = { build: 50 };
      const batch: MergeTrainItem[] = [
        { id: "a", arrivalMs: 0, stageDurationsMs: overrides },
        { id: "b", arrivalMs: 20 },
      ];
      const stages: MergeTrainStage[] = [
        { name: "lint", durationMs: 100, concurrency: 1 },
        { name: "build", durationMs: 300, concurrency: 1 },
      ];
      const batchSnapshot = JSON.stringify(batch);
      const stagesSnapshot = JSON.stringify(stages);
      const overridesSnapshot = JSON.stringify(overrides);

      simulateMergeTrainBatch(batch, { stages });

      expect(JSON.stringify(batch)).toBe(batchSnapshot);
      expect(JSON.stringify(stages)).toBe(stagesSnapshot);
      expect(JSON.stringify(overrides)).toBe(overridesSnapshot);
      expect(Object.keys(overrides)).toEqual(["build"]);
    });

    it("does not sort or reorder the caller's batch array", () => {
      const batch: MergeTrainItem[] = [{ id: "b", arrivalMs: 100 }, { id: "a", arrivalMs: 0 }];
      simulateMergeTrainBatch(batch, { stages: THREE_STAGES });
      expect(batch.map((item) => item.id)).toEqual(["b", "a"]);
    });
  });

  describe("result invariants", () => {
    it("reports items sorted by id and completionOrder by completion then input order", () => {
      const result = simulateMergeTrainBatch([{ id: "z" }, { id: "a" }, { id: "m" }], {
        stages: [{ name: "ci", durationMs: 10 }],
      });
      expect(result.items.map((item) => item.id)).toEqual(["a", "m", "z"]);
      expect(result.completionOrder).toEqual(["z", "a", "m"]);
    });

    it("keeps every item's accounting consistent", () => {
      const result = simulateMergeTrainBatch(
        [
          { id: "a" },
          { id: "b", arrivalMs: 25, stageDurationsMs: { build: 120 } },
          { id: "c", arrivalMs: 80 },
          { id: "d", arrivalMs: 160 },
        ],
        { stages: THREE_STAGES },
      );
      for (const item of result.items) {
        expect(item.merged).toBe(true);
        expect(item.completionMs).not.toBeNull();
        expect(item.turnaroundMs).toBe(item.completionMs! - item.arrivalMs);
        expect(item.turnaroundMs).toBe(item.waitMs + item.processingMs);
        expect(item.startMs).toBeGreaterThanOrEqual(item.arrivalMs);
        expect(item.waitMs).toBeGreaterThanOrEqual(0);
        expect(item.processingMs).toBeGreaterThan(0);
      }
    });

    it("aggregates totals from the per-item results", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a" }, { id: "b", arrivalMs: 40 }, { id: "c", arrivalMs: 90 }],
        { stages: THREE_STAGES },
      );
      const waits = result.items.map((item) => item.waitMs);
      const processing = result.items.map((item) => item.processingMs);
      expect(result.totalWaitMs).toBe(waits.reduce((sum, value) => sum + value, 0));
      expect(result.averageWaitMs).toBe(result.totalWaitMs / result.items.length);
      expect(result.maxWaitMs).toBe(Math.max(...waits));
      expect(result.totalProcessingMs).toBe(processing.reduce((sum, value) => sum + value, 0));
      expect(result.batchSize).toBe(result.items.length);
      expect(result.completedCount).toBe(result.completionOrder.length);
    });

    it("lists completions in the same order as completionOrder", () => {
      const result = simulateMergeTrainBatch([{ id: "b" }, { id: "a" }, { id: "c", arrivalMs: 30 }], {
        stages: THREE_STAGES,
      });
      expect(result.completions.map((completion) => completion.id)).toEqual(result.completionOrder);
      expect(result.completions.map((completion) => completion.position)).toEqual(
        result.completionOrder.map((_, index) => index + 1),
      );
      const completionTimes = result.completionOrder.map((id) => byId(result)[id].completionMs!);
      expect(completionTimes).toEqual([...completionTimes].sort((x, y) => x - y));
    });

    it("starts makespan at the earliest arrival and ends at the last completion", () => {
      const result = simulateMergeTrainBatch(
        [{ id: "a", arrivalMs: 20 }, { id: "b", arrivalMs: 0 }, { id: "c", arrivalMs: 300 }],
        { stages: [{ name: "ci", durationMs: 100 }] },
      );
      expect(result.startMs).toBe(0);
      expect(result.endMs).toBe(400);
      expect(result.makespanMs).toBe(400);
      const lastEvent: TimelineEvent = result.timeline[result.timeline.length - 1];
      expect(lastEvent).toEqual({ timeMs: 400, id: "c", stage: "ci", kind: "complete" });
      expect(Math.max(...result.items.map((item) => item.completionMs!))).toBe(result.endMs);
    });

    it("supports a large batch without losing an item", () => {
      const batch: MergeTrainItem[] = Array.from({ length: 40 }, (_, index) => ({
        id: `pr-${String(index).padStart(2, "0")}`,
        arrivalMs: index % 5 === 0 ? index * 10 : undefined,
      }));
      const result = simulateMergeTrainBatch(batch, {
        stages: [
          { name: "lint", durationMs: 20, concurrency: 4 },
          { name: "build", durationMs: 60, concurrency: 2 },
          { name: "test", durationMs: 120, concurrency: 3 },
        ],
      });
      expect(result.batchSize).toBe(40);
      expect(result.completedCount).toBe(40);
      expect(result.completionOrder).toHaveLength(40);
      expect(new Set(result.completionOrder).size).toBe(40);
      expect(result.timeline).toHaveLength(40 * 3 * 2);
      for (const item of result.items) {
        expect(item.merged).toBe(true);
        expect(item.processingMs).toBe(200);
        expect(item.turnaroundMs).toBe(item.waitMs + 200);
      }
    });

    it("respects stage concurrency for every instant of the timeline", () => {
      const stages: MergeTrainStage[] = [
        { name: "lint", durationMs: 30, concurrency: 2 },
        { name: "build", durationMs: 50, concurrency: 1 },
        { name: "test", durationMs: 40, concurrency: 3 },
      ];
      const batch: MergeTrainItem[] = Array.from({ length: 12 }, (_, index) => ({ id: `i${index}`, arrivalMs: index * 7 }));
      const result = simulateMergeTrainBatch(batch, { stages });
      for (const stage of stages) {
        const stageEvents = result.timeline.filter((event) => event.stage === stage.name);
        const times = [...new Set(stageEvents.map((event) => event.timeMs))].sort((x, y) => x - y);
        for (const time of times) {
          let running = 0;
          for (const event of stageEvents) {
            if (event.kind === "start" && event.timeMs <= time) running += 1;
            if (event.kind === "complete" && event.timeMs <= time) running -= 1;
          }
          expect(running).toBeGreaterThanOrEqual(0);
          expect(running).toBeLessThanOrEqual(stage.concurrency ?? 1);
        }
      }
    });
  });

  describe("validation", () => {
    const validStage: MergeTrainStage = { name: "ci", durationMs: 100 };

    describe("stages", () => {
      it("rejects a stage without a duration", () => {
        expect(() => simulateMergeTrainBatch([{ id: "a" }], { stages: [{ name: "ci" } as unknown as MergeTrainStage] })).toThrow(RangeError);
      });

      it("rejects a zero or negative stage duration", () => {
        for (const durationMs of [0, -1, -0.5]) {
          expect(() => simulateMergeTrainBatch([{ id: "a" }], { stages: [{ name: "ci", durationMs }] })).toThrow(RangeError);
        }
      });

      it("rejects a non-finite stage duration", () => {
        for (const durationMs of [NaN, Infinity, -Infinity]) {
          expect(() => simulateMergeTrainBatch([{ id: "a" }], { stages: [{ name: "ci", durationMs }] })).toThrow(RangeError);
        }
      });

      it("rejects a non-integer or non-positive concurrency", () => {
        for (const concurrency of [0, -1, 1.5, NaN, Infinity]) {
          expect(() => simulateMergeTrainBatch([{ id: "a" }], { stages: [{ name: "ci", durationMs: 1, concurrency }] })).toThrow(RangeError);
        }
      });

      it("rejects an empty stage name", () => {
        expect(() => simulateMergeTrainBatch([{ id: "a" }], { stages: [{ name: "", durationMs: 1 }] })).toThrow(TypeError);
      });

      it("rejects duplicate stage names", () => {
        expect(() =>
          simulateMergeTrainBatch([{ id: "a" }], {
            stages: [
              { name: "ci", durationMs: 1 },
              { name: "ci", durationMs: 2 },
            ],
          }),
        ).toThrow(/Duplicate stage name/);
      });

      it("rejects a non-array stage list", () => {
        expect(() =>
          simulateMergeTrainBatch([{ id: "a" }], { stages: validStage as unknown as MergeTrainStage[] }),
        ).toThrow(TypeError);
      });
    });

    describe("items", () => {
      it("rejects a non-array batch", () => {
        expect(() => simulateMergeTrainBatch({ id: "a" } as unknown as MergeTrainItem[])).toThrow(TypeError);
      });

      it("rejects an empty or missing item id", () => {
        expect(() => simulateMergeTrainBatch([{ id: "" }])).toThrow(TypeError);
        expect(() => simulateMergeTrainBatch([{} as unknown as MergeTrainItem])).toThrow(TypeError);
        expect(() => simulateMergeTrainBatch([{ id: 7 } as unknown as MergeTrainItem])).toThrow(TypeError);
      });

      it("rejects duplicate item ids", () => {
        expect(() => simulateMergeTrainBatch([{ id: "a" }, { id: "a", arrivalMs: 50 }])).toThrow(/Duplicate item id/);
      });

      it("rejects a negative or non-finite arrival", () => {
        for (const arrivalMs of [-1, NaN, Infinity, -Infinity]) {
          expect(() => simulateMergeTrainBatch([{ id: "a" }, { id: "b", arrivalMs }])).toThrow(RangeError);
        }
      });

      it("rejects an invalid stage override", () => {
        for (const value of [0, -5, NaN, Infinity]) {
          expect(() => simulateMergeTrainBatch([{ id: "a", stageDurationsMs: { lint: value } }], { stages: THREE_STAGES })).toThrow(RangeError);
        }
      });

      it("rejects a non-object override map", () => {
        expect(() =>
          simulateMergeTrainBatch([{ id: "a", stageDurationsMs: [] as unknown as Record<string, number> }]),
        ).toThrow(TypeError);
        expect(() =>
          simulateMergeTrainBatch([{ id: "a", stageDurationsMs: null as unknown as Record<string, number> }]),
        ).toThrow(TypeError);
      });

      it("reports the offending index in the error message", () => {
        expect(() => simulateMergeTrainBatch([{ id: "a" }, { id: "b" }, { id: "c", arrivalMs: -3 }])).toThrow(/batch\[2\]\.arrivalMs/);
        expect(() =>
          simulateMergeTrainBatch([{ id: "a" }], { stages: [validStage, { name: "bad", durationMs: 0 }] }),
        ).toThrow(/stages\[1\]\.durationMs/);
      });
    });

    it("validates options as an object", () => {
      expect(() => simulateMergeTrainBatch([{ id: "a" }], null as unknown as BatchSimulationOptions)).toThrow(TypeError);
      expect(() => simulateMergeTrainBatch([{ id: "a" }], "stages" as unknown as BatchSimulationOptions)).toThrow(TypeError);
      expect(() => simulateMergeTrainBatch([{ id: "a" }], [validStage] as unknown as BatchSimulationOptions)).toThrow(TypeError);
    });

    it("rejects array-shaped stages and items", () => {
      expect(() =>
        simulateMergeTrainBatch([{ id: "a" }], { stages: [["lint"] as unknown as MergeTrainStage] }),
      ).toThrow(TypeError);
      expect(() => simulateMergeTrainBatch([["a"] as unknown as MergeTrainItem])).toThrow(TypeError);
    });

    it("validates stages before items", () => {
      expect(() =>
        simulateMergeTrainBatch([{ id: "" }], { stages: [{ name: "ci", durationMs: 0 }] }),
      ).toThrow(/stages\[0\]\.durationMs/);
    });

    it("still accepts an empty batch with valid stages and rejects an empty batch with invalid stages", () => {
      expect(simulateMergeTrainBatch([], { stages: [validStage] }).batchSize).toBe(0);
      expect(() => simulateMergeTrainBatch([], { stages: [{ name: "ci", durationMs: 0 }] })).toThrow(RangeError);
    });
  });
});
