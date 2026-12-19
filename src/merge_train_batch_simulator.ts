// Deterministic merge-train batch simulator.
//
// A merge train lands pull requests one at a time through an ordered list of
// CI stages (for example lint, build, unit tests, integration tests). Each
// stage runs on a fixed number of parallel runners, so a stage processes the
// item that arrived first; every item passes through the stages in order and
// only completes once it has finished the last stage.
//
// The simulation is a straight event loop over a virtual clock: the next
// arrival or stage completion is processed in time order. Ties are broken by
// kind (completions before arrivals, so a freed runner is filled before a
// waiting item is recorded with an extra wait tick), then by the order in
// which the competing stage runs started, then by stage index. The same batch
// always produces the same timeline, and the input objects are never mutated.
//
// Zero runtime dependencies.

/** One pull request to simulate through the merge train. */
export interface MergeTrainItem {
  /** Unique identifier of the item (for example a pull request id). */
  id: string;
  /**
   * How long the item waits before it is ready to enter the train.
   * Non-negative finite milliseconds; defaults to 0 (ready at time zero).
   */
  arrivalMs?: number;
  /**
   * Optional per-stage duration overrides in milliseconds, keyed by stage name.
   * A missing stage falls back to the stage's default duration.
   */
  stageDurationsMs?: Readonly<Record<string, number>>;
}

/** One ordered CI stage every item has to pass. */
export interface MergeTrainStage {
  /** Stage name, unique within the batch. */
  name: string;
  /** How long one item takes to pass this stage, in milliseconds. Must be a positive finite number. */
  durationMs: number;
  /** How many items the stage can run at once. Defaults to 1 (a strictly serial stage). */
  concurrency?: number;
}

/** One item finished its last stage and would merge. */
export interface CompletionEvent {
  /** Item id. */
  id: string;
  /** Stage whose runner was released. */
  stage: string;
  /** Simulation time in milliseconds when the last stage finished. */
  timeMs: number;
  /** Position of the item in `BatchSimulationResult.completionOrder`. */
  position: number;
}

/** One entry of the deterministic batch timeline. */
export interface TimelineEvent {
  /** Simulation time in milliseconds. */
  timeMs: number;
  /** Item id the event belongs to. */
  id: string;
  /** Stage name the event belongs to. */
  stage: string;
  /**
   * `"start"` when the item occupies a runner of the stage, `"complete"` when
   * a stage finished (for the last stage this is also the completion order).
   */
  kind: "start" | "complete";
}

/** Per-item outcome of the simulation. */
export interface ItemSimulationResult {
  /** Item id. */
  id: string;
  /** Time the item became ready to enter the train, in milliseconds. */
  arrivalMs: number;
  /** Time the item started the first stage, in milliseconds. */
  startMs: number;
  /** Time the item finished the last stage, in milliseconds; null when it never merged. */
  completionMs: number | null;
  /**
   * Total time the item spent waiting before it could start a stage, summed
   * over stages: the wait for the first stage after arrival plus every wait
   * between consecutive stages. In milliseconds.
   */
  waitMs: number;
  /** Time the item spent inside CI stages (working on runners), in milliseconds. */
  processingMs: number;
  /** Time from the item's arrival until it completed; null when it never merged. */
  turnaroundMs: number | null;
  /** True when the item finished every stage. */
  merged: boolean;
}

/** Deterministic result of simulating one merge-train batch. */
export interface BatchSimulationResult {
  /** Item ids in the order they completed the last stage. */
  completionOrder: string[];
  /** Per-item outcomes, sorted by id. */
  items: ItemSimulationResult[];
  /** Merge events for every completed item, in completion order. */
  completions: CompletionEvent[];
  /** Batch timeline of stage starts and completions. */
  timeline: TimelineEvent[];
  /** Number of items in the batch. */
  batchSize: number;
  /** Number of items that finished the batch (same as `batchSize`). */
  completedCount: number;
  /** Earliest item arrival; 0 when the batch is empty. */
  startMs: number;
  /** Simulation time of the last timeline event; 0 when the batch is empty. */
  endMs: number;
  /** endMs - startMs; 0 when the batch is empty. */
  makespanMs: number;
  /** Sum of every item's waitMs. */
  totalWaitMs: number;
  /** Mean of every item's waitMs; 0 when the batch is empty. */
  averageWaitMs: number;
  /** Largest item waitMs; 0 when the batch is empty. */
  maxWaitMs: number;
  /** Sum of every item's processingMs. */
  totalProcessingMs: number;
}

/** Options for {@link simulateMergeTrainBatch}. */
export interface BatchSimulationOptions {
  /**
   * Ordered CI stages. Defaults to a single serial stage named `"ci"` with a
   * duration of 1000 ms and concurrency 1.
   */
  stages?: readonly MergeTrainStage[];
}

/** Default stage used when `options.stages` is omitted. */
export const DEFAULT_STAGES: readonly MergeTrainStage[] = Object.freeze([
  Object.freeze({ name: "ci", durationMs: 1000, concurrency: 1 }),
]);

interface NormalizedStage {
  name: string;
  durationMs: number;
  concurrency: number;
}

interface NormalizedItem {
  id: string;
  arrivalMs: number;
  durations: Map<string, number>;
  /** Position in arrival order; breaks every tie deterministically. */
  order: number;
}

interface Completion {
  kind: "complete";
  timeMs: number;
  stageIndex: number;
  /** Arrival-order rank of the item (also its index in the sorted batch). */
  itemRank: number;
  /** Monotonic counter of the start that began this stage run. */
  startSeq: number;
}

interface Arrival {
  kind: "arrive";
  timeMs: number;
  itemRank: number;
}

type Event = Completion | Arrival;

interface ItemState {
  startMs: number;
  completionMs: number | null;
  waitMs: number;
  processingMs: number;
  merged: boolean;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function requirePositiveInteger(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

function requirePositiveDuration(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${String(value)}`);
  }
  return value;
}

function requireNonNegativeDuration(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number, got ${String(value)}`);
  }
  return value;
}

function normalizeStages(stages: readonly MergeTrainStage[] | undefined): NormalizedStage[] {
  const input = stages ?? DEFAULT_STAGES;
  if (!Array.isArray(input)) {
    throw new TypeError("stages must be an array of merge train stages");
  }
  const out: NormalizedStage[] = [];
  const seen = new Set<string>();
  input.forEach((stage, index) => {
    if (typeof stage !== "object" || stage === null || Array.isArray(stage)) {
      throw new TypeError(`stages[${index}] must be an object`);
    }
    if (typeof stage.name !== "string" || stage.name.length === 0) {
      throw new TypeError(`stages[${index}].name must be a non-empty string`);
    }
    if (seen.has(stage.name)) {
      throw new Error(`Duplicate stage name: ${JSON.stringify(stage.name)}`);
    }
    seen.add(stage.name);
    out.push({
      name: stage.name,
      durationMs: requirePositiveDuration(`stages[${index}].durationMs`, stage.durationMs),
      concurrency: requirePositiveInteger(
        `stages[${index}].concurrency`,
        stage.concurrency ?? 1,
      ),
    });
  });
  return out;
}

function normalizeItems(items: readonly MergeTrainItem[]): NormalizedItem[] {
  if (!Array.isArray(items)) {
    throw new TypeError("batch must be an array of merge train items");
  }
  const out: NormalizedItem[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new TypeError(`batch[${index}] must be an object`);
    }
    if (typeof item.id !== "string" || item.id.length === 0) {
      throw new TypeError(`batch[${index}].id must be a non-empty string`);
    }
    if (seen.has(item.id)) {
      throw new Error(`Duplicate item id: ${JSON.stringify(item.id)}`);
    }
    seen.add(item.id);
    const arrivalMs = requireNonNegativeDuration(
      `batch[${index}].arrivalMs`,
      item.arrivalMs ?? 0,
    );
    const durations = new Map<string, number>();
    const overrides = item.stageDurationsMs;
    if (overrides !== undefined) {
      if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) {
        throw new TypeError(`batch[${index}].stageDurationsMs must be an object`);
      }
      for (const [stageName, value] of Object.entries(overrides)) {
        durations.set(
          stageName,
          requirePositiveDuration(
            `batch[${index}].stageDurationsMs[${JSON.stringify(stageName)}]`,
            value as number,
          ),
        );
      }
    }
    out.push({ id: item.id, arrivalMs, durations, order: index });
  });
  // The whole simulation runs on items in arrival order (ties keep input
  // order). Stage queues are therefore plain FIFO lists, and every tie-break
  // reduces to comparing arrival-order ranks.
  out.sort((a, b) => a.arrivalMs - b.arrivalMs || a.order - b.order);
  out.forEach((item, rank) => {
    item.order = rank;
  });
  return out;
}

// Total order on events: by time, then completions before arrivals. Two stage
// runs that finish at the same instant are ordered by when they started (the
// run that started first vacates its runner first; a stage run that started
// later can only belong to a later stage), which is completely deterministic.
function compareEvents(a: Event, b: Event): number {
  if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
  if (a.kind !== b.kind) return a.kind === "complete" ? -1 : 1;
  if (a.kind === "complete" && b.kind === "complete") {
    return a.startSeq - b.startSeq || a.stageIndex - b.stageIndex;
  }
  return a.itemRank - b.itemRank;
}

/**
 * Simulates one merge-train batch through the given ordered CI stages.
 *
 * Every item enters the first stage at its arrival time (or as soon as a
 * runner of that stage is free), then the next stage, and so on. A stage with
 * `concurrency` runners processes waiting items first-come-first-served, with
 * ties broken by input order. Items never share a runner across stages.
 *
 * Returns the completion order (time of finishing the last stage, ties broken
 * by item id), per-item waits and processing times, and the full deterministic
 * timeline. The inputs are never mutated and no clock is consulted.
 *
 * @throws RangeError when a duration is not a positive finite number, an
 * arrival is negative or non-finite, or a concurrency is not a positive integer.
 * @throws TypeError when a stage, item, id, or name is missing or malformed.
 * @throws Error on duplicate stage names or duplicate item ids.
 */
export function simulateMergeTrainBatch(
  batch: readonly MergeTrainItem[],
  options: BatchSimulationOptions = {},
): BatchSimulationResult {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError("options must be an object");
  }
  const stages = normalizeStages(options.stages);
  const items = normalizeItems(batch);

  if (items.length === 0) {
    return {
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
    };
  }

  const startMs = items[0].arrivalMs;
  const states: ItemState[] = items.map(() => ({
    startMs: 0,
    completionMs: null,
    waitMs: 0,
    processingMs: 0,
    merged: false,
  }));

  if (stages.length === 0) {
    // No stages means no CI work: entries are never dispatched, so every item
    // stays unmerged and the timeline is empty.
    return {
      completionOrder: [],
      items: items
        .map((item) => ({
          id: item.id,
          arrivalMs: item.arrivalMs,
          startMs: 0,
          completionMs: null,
          waitMs: 0,
          processingMs: 0,
          turnaroundMs: null,
          merged: false,
        }))
        .sort((a, b) => compareCodeUnits(a.id, b.id)),
      completions: [],
      timeline: [],
      batchSize: items.length,
      completedCount: 0,
      startMs: 0,
      endMs: 0,
      makespanMs: 0,
      totalWaitMs: 0,
      averageWaitMs: 0,
      maxWaitMs: 0,
      totalProcessingMs: 0,
    };
  }

  // queue[stageIndex] lists the arrival-order ranks of the items waiting for
  // a runner of that stage, oldest first; active[stageIndex] lists the ranks
  // currently occupying a runner. queuedSince[rank] is the time the item
  // started waiting for its current stage, so every event can charge each
  // waiting item exactly the time that elapsed since the previous event.
  const queue: number[][] = stages.map(() => []);
  const active: number[][] = stages.map(() => []);
  const queuedSince: number[] = items.map(() => 0);
  const timeline: TimelineEvent[] = [];
  const completionOrder: string[] = [];
  const completions: CompletionEvent[] = [];
  const events: Event[] = [];
  let nextArrival = 0;
  let startSeq = 0;

  const pushEvent = (event: Event): void => {
    events.push(event);
    events.sort(compareEvents);
  };

  // Adds the time elapsed since each queued item last started waiting and
  // moves its marker to `now`. Runs on every event that touches the stage,
  // so wait is never charged twice or missed.
  const accrueWait = (stageIndex: number, now: number): void => {
    const queued = queue[stageIndex];
    if (queued.length === 0) return;
    for (const rank of queued) {
      const charge = now - queuedSince[rank];
      if (charge > 0) states[rank].waitMs += charge;
      queuedSince[rank] = now;
    }
  };

  const enqueue = (stageIndex: number, rank: number, readyAt: number): void => {
    queuedSince[rank] = readyAt;
    queue[stageIndex].push(rank);
  };

  // Starts waiting items, in queue order, on every free runner at `now`.
  const dispatch = (stageIndex: number, now: number): void => {
    accrueWait(stageIndex, now);
    const stage = stages[stageIndex];
    while (
      queue[stageIndex].length > 0 &&
      active[stageIndex].length < stage.concurrency
    ) {
      const rank = queue[stageIndex].shift() as number;
      const item = items[rank];
      const state = states[rank];
      if (stageIndex === 0) state.startMs = now;
      const duration = item.durations.get(stage.name) ?? stage.durationMs;
      state.processingMs += duration;
      active[stageIndex].push(rank);
      timeline.push({ timeMs: now, id: item.id, stage: stage.name, kind: "start" });
      pushEvent({
        kind: "complete",
        timeMs: now + duration,
        stageIndex,
        itemRank: rank,
        startSeq: startSeq++,
      });
    }
  };

  // The arrival event of the first item that is not in the batch yet goes
  // on the event list, so a stage completion and a future arrival are always
  // processed in time order.
  const scheduleNextArrival = (): void => {
    if (nextArrival < items.length) {
      pushEvent({
        kind: "arrive",
        timeMs: items[nextArrival].arrivalMs,
        itemRank: nextArrival,
      });
    }
  };

  // Every item arriving at the earliest arrival time is already ready.
  while (nextArrival < items.length && items[nextArrival].arrivalMs === startMs) {
    enqueue(0, nextArrival, startMs);
    nextArrival += 1;
  }
  dispatch(0, startMs);
  scheduleNextArrival();

  while (events.length > 0) {
    const event = events.shift() as Event;
    const now = event.timeMs;

    if (event.kind === "arrive") {
      // One arrival event is scheduled at a time and carries the next item in
      // arrival order; it is simply enqueued and the one after it scheduled.
      enqueue(0, event.itemRank, now);
      nextArrival = event.itemRank + 1;
      dispatch(0, now);
      scheduleNextArrival();
      continue;
    }

    const { stageIndex, itemRank } = event;
    const item = items[itemRank];
    const state = states[itemRank];
    const stage = stages[stageIndex];
    active[stageIndex] = active[stageIndex].filter((other) => other !== itemRank);
    timeline.push({ timeMs: now, id: item.id, stage: stage.name, kind: "complete" });

    if (stageIndex + 1 < stages.length) {
      // The item leaves this stage and starts waiting for the next one now.
      enqueue(stageIndex + 1, itemRank, now);
      dispatch(stageIndex + 1, now);
    } else {
      state.completionMs = now;
      state.merged = true;
      completionOrder.push(item.id);
      completions.push({
        id: item.id,
        stage: stage.name,
        timeMs: now,
        position: completionOrder.length,
      });
    }
    dispatch(stageIndex, now);
  }

  const itemResults: ItemSimulationResult[] = items
    .map((item, rank) => {
      const state = states[rank];
      return {
        id: item.id,
        arrivalMs: item.arrivalMs,
        startMs: state.startMs,
        completionMs: state.completionMs,
        waitMs: state.waitMs,
        processingMs: state.processingMs,
        turnaroundMs:
          state.completionMs === null ? null : state.completionMs - item.arrivalMs,
        merged: state.merged,
      };
    })
    .sort((a, b) => compareCodeUnits(a.id, b.id));

  const totalWaitMs = itemResults.reduce((sum, item) => sum + item.waitMs, 0);
  const maxWaitMs = itemResults.reduce((max, item) => Math.max(max, item.waitMs), 0);
  const totalProcessingMs = itemResults.reduce((sum, item) => sum + item.processingMs, 0);
  const lastEvent = timeline[timeline.length - 1];
  const endMs = lastEvent?.timeMs ?? startMs;

  return {
    completionOrder,
    items: itemResults,
    completions,
    timeline,
    batchSize: items.length,
    completedCount: completionOrder.length,
    startMs,
    endMs,
    makespanMs: endMs - startMs,
    totalWaitMs,
    averageWaitMs: totalWaitMs / items.length,
    maxWaitMs,
    totalProcessingMs,
  };
}
