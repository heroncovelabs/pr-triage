// Deterministic merge of parallel CI shard failure logs.
//
// Test suites split across N parallel shards produce N independent logs. This
// module parses every shard log, deduplicates failures that occur in more than
// one shard (same runner, file and test), and builds a single triage report
// that keeps, for every failure, which shards it failed in and when those
// shards ran. It has zero runtime dependencies beyond the local log parser,
// treats its input as read-only, and always produces the same output for the
// same input regardless of shard order.

import { parseCiLog, type ParsedFailure } from "./parsers.js";

export interface ShardLog {
  /** Unique shard identifier, e.g. "1/4" or "shard-2". */
  shard: string;
  /** Raw log text of the shard. */
  log: string;
  /** Shard start time in epoch milliseconds, when known. */
  startedAtMs?: number | null;
  /** Shard wall-clock duration in milliseconds, when known. */
  durationMs?: number | null;
}

export interface ShardTiming {
  shard: string;
  startedAtMs: number | null;
  durationMs: number | null;
  /** startedAtMs + durationMs, or null when either is unknown. */
  finishedAtMs: number | null;
}

export interface ShardOccurrence extends ShardTiming {
  /** Failure message as reported by this shard. */
  message: string;
}

export interface MergedShardFailure {
  runner: ParsedFailure["runner"];
  filePath: string | null;
  testName: string;
  /** Message from the first occurrence (in shard order). */
  message: string;
  /** Sorted identifiers of the shards in which this failure occurred. */
  shards: string[];
  /** One entry per shard occurrence, sorted by shard identifier. */
  occurrences: ShardOccurrence[];
  /** Earliest known start time among the shards that hit this failure. */
  firstSeenAtMs: number | null;
}

export interface ShardSummary extends ShardTiming {
  /** Number of distinct failures parsed from this shard's log. */
  failureCount: number;
}

export interface ShardMergeReport {
  totalShards: number;
  /** Shards with at least one parsed failure. */
  failedShards: number;
  /** Per-shard timing and failure counts, sorted by shard identifier. */
  shards: ShardSummary[];
  /** Deduplicated failures sorted by file path, test name and runner. */
  failures: MergedShardFailure[];
  /** Earliest known shard start, or null when no start time is known. */
  startedAtMs: number | null;
  /** Latest known shard finish, or null when no finish time is known. */
  finishedAtMs: number | null;
  /** finishedAtMs - startedAtMs, or null when either is unknown. */
  wallClockMs: number | null;
  /** Sum of all known shard durations. */
  totalShardDurationMs: number;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validTime(value: number | null | undefined, field: string, shard: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`shard "${shard}": ${field} must be a finite non-negative number`);
  }
  return value;
}

function shardTiming(shard: ShardLog): ShardTiming {
  const startedAtMs = validTime(shard.startedAtMs, "startedAtMs", shard.shard);
  const durationMs = validTime(shard.durationMs, "durationMs", shard.shard);
  const finishedAtMs = startedAtMs !== null && durationMs !== null ? startedAtMs + durationMs : null;
  return { shard: shard.shard, startedAtMs, durationMs, finishedAtMs };
}

function failureKey(failure: ParsedFailure): string {
  return JSON.stringify([failure.runner, failure.filePath, failure.testName]);
}

function compareFailures(a: MergedShardFailure, b: MergedShardFailure): number {
  return (
    compareStrings(a.filePath ?? "", b.filePath ?? "") ||
    compareStrings(a.testName, b.testName) ||
    compareStrings(a.runner, b.runner)
  );
}

function minKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.min(...known) : null;
}

function maxKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

export function mergeShardLogs(shardLogs: readonly ShardLog[]): ShardMergeReport {
  const seenShards = new Set<string>();
  for (const { shard } of shardLogs) {
    if (shard.trim() === "") throw new Error("shard identifier must be a non-empty string");
    if (seenShards.has(shard)) throw new Error(`duplicate shard identifier "${shard}"`);
    seenShards.add(shard);
  }

  const ordered = [...shardLogs].sort((a, b) => compareStrings(a.shard, b.shard));
  const shards: ShardSummary[] = [];
  const merged = new Map<string, MergedShardFailure>();

  for (const shardLog of ordered) {
    const timing = shardTiming(shardLog);
    const parsed = parseCiLog(shardLog.log);
    const keysInShard = new Set<string>();

    for (const failure of parsed) {
      const key = failureKey(failure);
      // A shard reporting the same test twice still counts as one occurrence.
      if (keysInShard.has(key)) continue;
      keysInShard.add(key);

      const occurrence: ShardOccurrence = { ...timing, message: failure.message };
      const existing = merged.get(key);
      if (existing) {
        existing.shards.push(timing.shard);
        existing.occurrences.push(occurrence);
        existing.firstSeenAtMs = minKnown([existing.firstSeenAtMs, timing.startedAtMs]);
      } else {
        merged.set(key, {
          runner: failure.runner,
          filePath: failure.filePath,
          testName: failure.testName,
          message: failure.message,
          shards: [timing.shard],
          occurrences: [occurrence],
          firstSeenAtMs: timing.startedAtMs,
        });
      }
    }

    shards.push({ ...timing, failureCount: keysInShard.size });
  }

  const startedAtMs = minKnown(shards.map((shard) => shard.startedAtMs));
  const finishedAtMs = maxKnown(shards.map((shard) => shard.finishedAtMs));
  const wallClockMs = startedAtMs !== null && finishedAtMs !== null ? finishedAtMs - startedAtMs : null;

  return {
    totalShards: shards.length,
    failedShards: shards.filter((shard) => shard.failureCount > 0).length,
    shards,
    failures: [...merged.values()].sort(compareFailures),
    startedAtMs,
    finishedAtMs,
    wallClockMs,
    totalShardDurationMs: shards.reduce((sum, shard) => sum + (shard.durationMs ?? 0), 0),
  };
}
