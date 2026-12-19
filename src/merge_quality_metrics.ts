// Deterministic merge-quality metrics across PR triage histories.
//
// Each history is the ordered list of triage events recorded for one pull
// request. From those histories this module derives how often accepted PRs
// merge without any repair round, how many repair rounds PRs typically need,
// and how long merged PRs take to land.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies, performs no I/O and never mutates its inputs. The same input
// always produces the same output.

export type TriageEventKind = "opened" | "accepted" | "repair" | "merged" | "closed";

export interface TriageEvent {
  kind: TriageEventKind;
  /** Event time in epoch milliseconds. */
  at: number;
}

export interface PrTriageHistory {
  prId: string;
  events: readonly TriageEvent[];
}

export interface PrMergeOutcome {
  prId: string;
  accepted: boolean;
  merged: boolean;
  /** Number of `repair` events recorded before the merge (or overall if unmerged). */
  repairRounds: number;
  /** Milliseconds from the earliest event to the first merge; null if unmerged. */
  timeToMergeMs: number | null;
}

export interface RepairRoundBucket {
  repairRounds: number;
  prCount: number;
}

export interface TimeToMergeSummary {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  p90Ms: number;
}

export interface MergeQualityMetrics {
  totalPrs: number;
  acceptedPrs: number;
  mergedPrs: number;
  /** Accepted PRs that merged with zero repair rounds. */
  mergedWithoutRepairPrs: number;
  /** mergedWithoutRepairPrs / acceptedPrs; 0 when nothing was accepted. */
  acceptedToMergedWithoutRepairRate: number;
  /** Share of all PRs that needed at least one repair round; 0 when empty. */
  repairRate: number;
  /** Mean repair rounds per PR; 0 when empty. */
  meanRepairRounds: number;
  /** PR counts per repair-round count, sorted by repairRounds ascending. */
  repairRoundFrequency: RepairRoundBucket[];
  /** Summary over merged PRs; null when no PR merged. */
  timeToMerge: TimeToMergeSummary | null;
  /** Per-PR outcomes sorted by prId. */
  outcomes: PrMergeOutcome[];
}

const EVENT_KINDS: ReadonlySet<string> = new Set<TriageEventKind>([
  "opened",
  "accepted",
  "repair",
  "merged",
  "closed",
]);

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateHistory(history: PrTriageHistory): void {
  if (typeof history.prId !== "string" || history.prId.length === 0) {
    throw new TypeError("prId must be a non-empty string");
  }
  for (const event of history.events) {
    if (!EVENT_KINDS.has(event.kind)) {
      throw new TypeError(
        `Invalid event kind for PR ${JSON.stringify(history.prId)}: ${JSON.stringify(event.kind)}`,
      );
    }
    if (!Number.isFinite(event.at)) {
      throw new RangeError(
        `Invalid event time for PR ${JSON.stringify(history.prId)}: ${event.at}`,
      );
    }
  }
}

/** Nearest-rank percentile over an ascending, non-empty list. */
function percentile(sorted: readonly number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * Derives the merge outcome of a single PR. Events are ordered by time
 * (ties keep their input order); only repairs up to the first merge count.
 */
export function summarizePrHistory(history: PrTriageHistory): PrMergeOutcome {
  validateHistory(history);
  const events = history.events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index)
    .map(({ event }) => event);

  let accepted = false;
  let repairRounds = 0;
  let mergedAt: number | null = null;
  for (const event of events) {
    if (event.kind === "merged") {
      mergedAt = event.at;
      break;
    }
    if (event.kind === "accepted") accepted = true;
    if (event.kind === "repair") repairRounds += 1;
  }

  return {
    prId: history.prId,
    accepted,
    merged: mergedAt !== null,
    repairRounds,
    timeToMergeMs: mergedAt === null ? null : mergedAt - events[0].at,
  };
}

/** Summarizes time-to-merge durations; null for an empty list. */
export function summarizeTimeToMerge(durationsMs: readonly number[]): TimeToMergeSummary | null {
  if (durationsMs.length === 0) return null;
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  const middle = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    count: sorted.length,
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    meanMs: total / sorted.length,
    medianMs,
    p90Ms: percentile(sorted, 90),
  };
}

/**
 * Computes merge-quality metrics across PR triage histories. A PR counts as
 * accepted only if it was accepted before it merged. Duplicate prIds throw.
 */
export function computeMergeQualityMetrics(
  histories: readonly PrTriageHistory[],
): MergeQualityMetrics {
  const seenPrIds = new Set<string>();
  const outcomes: PrMergeOutcome[] = [];
  for (const history of histories) {
    const outcome = summarizePrHistory(history);
    if (seenPrIds.has(outcome.prId)) {
      throw new Error(`Duplicate history for PR ${JSON.stringify(outcome.prId)}`);
    }
    seenPrIds.add(outcome.prId);
    outcomes.push(outcome);
  }
  outcomes.sort((a, b) => compareCodeUnits(a.prId, b.prId));

  const totalPrs = outcomes.length;
  const acceptedPrs = outcomes.filter((o) => o.accepted).length;
  const mergedPrs = outcomes.filter((o) => o.merged).length;
  const mergedWithoutRepairPrs = outcomes.filter(
    (o) => o.accepted && o.merged && o.repairRounds === 0,
  ).length;
  const repairedPrs = outcomes.filter((o) => o.repairRounds > 0).length;
  const totalRepairRounds = outcomes.reduce((sum, o) => sum + o.repairRounds, 0);

  const countsByRounds = new Map<number, number>();
  for (const { repairRounds } of outcomes) {
    countsByRounds.set(repairRounds, (countsByRounds.get(repairRounds) ?? 0) + 1);
  }
  const repairRoundFrequency = [...countsByRounds]
    .sort(([a], [b]) => a - b)
    .map(([repairRounds, prCount]) => ({ repairRounds, prCount }));

  const durations = outcomes.flatMap((o) => (o.timeToMergeMs === null ? [] : [o.timeToMergeMs]));

  return {
    totalPrs,
    acceptedPrs,
    mergedPrs,
    mergedWithoutRepairPrs,
    acceptedToMergedWithoutRepairRate: acceptedPrs === 0 ? 0 : mergedWithoutRepairPrs / acceptedPrs,
    repairRate: totalPrs === 0 ? 0 : repairedPrs / totalPrs,
    meanRepairRounds: totalPrs === 0 ? 0 : totalRepairRounds / totalPrs,
    repairRoundFrequency,
    timeToMerge: summarizeTimeToMerge(durations),
    outcomes,
  };
}
