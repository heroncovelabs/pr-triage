// Deterministic PR review SLA tracking against business-hour windows.
//
// Each timeline is the list of review events recorded for one pull request.
// From those timelines this module derives how long a PR waited for its first
// review, whether that wait breached the first-response SLA, and how long each
// revision round (author pushes an update, reviewer responds) took. All
// durations count only time inside the configured business-hour windows.
//
// The reference clock is explicit: callers pass `now`, which bounds every
// still-open wait. This module has zero runtime dependencies, performs no I/O
// and never mutates its inputs. The same input always produces the same output.

export type ReviewEventKind = "review_requested" | "reviewed" | "revised";

export interface ReviewEvent {
  kind: ReviewEventKind;
  /** Event time in epoch milliseconds. */
  at: number;
  /** Who produced the event; reviews by the PR author are ignored. */
  actor?: string;
}

export interface PullRequestReviewTimeline {
  prId: string;
  author: string;
  events: readonly ReviewEvent[];
}

export interface BusinessHours {
  /** Working days, 0 = Sunday … 6 = Saturday, in the local time zone. */
  days: readonly number[];
  /** Local start of the working window in hours, 0 <= startHour < endHour. */
  startHour: number;
  /** Local end of the working window in hours, endHour <= 24. */
  endHour: number;
  /** Fixed offset of the local time zone from UTC in minutes (default 0). */
  utcOffsetMinutes?: number;
}

export interface ReviewSlaOptions {
  /** Reference clock in epoch milliseconds; events after it are rejected. */
  now: number;
  /** Maximum business milliseconds allowed before the first review. */
  firstResponseSlaMs: number;
  /** Business-hour window; defaults to Monday–Friday 09:00–17:00 UTC. */
  businessHours?: BusinessHours;
}

export interface RevisionRound {
  revisedAt: number;
  /** Time of the review answering the revision; null while still open. */
  respondedAt: number | null;
  /** Business milliseconds until the response, or until `now` while open. */
  latencyMs: number;
}

export interface ReviewSlaReport {
  prId: string;
  /** First review request; null when review was never requested. */
  requestedAt: number | null;
  /** First non-author review at or after the request; null if none yet. */
  firstResponseAt: number | null;
  /** Business milliseconds from request to first response (or `now`). */
  waitMs: number | null;
  awaitingFirstResponse: boolean;
  firstResponseBreached: boolean;
  revisionRounds: RevisionRound[];
}

export interface DurationSummary {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  p90Ms: number;
}

export interface TeamSlaSummary {
  totalPrs: number;
  /** PRs with a review request, i.e. PRs the SLA applies to. */
  trackedPrs: number;
  respondedPrs: number;
  awaitingPrs: number;
  breachedPrs: number;
  /** breachedPrs / trackedPrs; 0 when nothing is tracked. */
  breachRate: number;
  /** First-response waits of tracked PRs, open waits measured to `now`. */
  wait: DurationSummary | null;
  revisionRoundCount: number;
  openRevisionRounds: number;
  /** Latency of completed revision rounds only. */
  revisionLatency: DurationSummary | null;
  /** Per-PR reports sorted by prId. */
  reports: ReviewSlaReport[];
}

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  days: [1, 2, 3, 4, 5],
  startHour: 9,
  endHour: 17,
  utcOffsetMinutes: 0,
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** 1970-01-01 was a Thursday. */
const EPOCH_WEEKDAY = 4;

const EVENT_KINDS: ReadonlySet<string> = new Set<ReviewEventKind>([
  "review_requested",
  "reviewed",
  "revised",
]);

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateBusinessHours(hours: BusinessHours): void {
  if (hours.days.length === 0) {
    throw new RangeError("businessHours.days must not be empty");
  }
  for (const day of hours.days) {
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new RangeError(`Invalid business day: ${day}`);
    }
  }
  const { startHour, endHour } = hours;
  if (
    !Number.isFinite(startHour) ||
    !Number.isFinite(endHour) ||
    startHour < 0 ||
    endHour > 24 ||
    startHour >= endHour
  ) {
    throw new RangeError(`Invalid business hours: ${startHour}-${endHour}`);
  }
  const offset = hours.utcOffsetMinutes ?? 0;
  if (!Number.isFinite(offset) || Math.abs(offset) > 14 * 60) {
    throw new RangeError(`Invalid utcOffsetMinutes: ${offset}`);
  }
}

function validateOptions(options: ReviewSlaOptions): BusinessHours {
  if (!Number.isFinite(options.now)) {
    throw new RangeError(`Invalid reference clock: ${options.now}`);
  }
  if (!Number.isFinite(options.firstResponseSlaMs) || options.firstResponseSlaMs < 0) {
    throw new RangeError(`Invalid firstResponseSlaMs: ${options.firstResponseSlaMs}`);
  }
  const hours = options.businessHours ?? DEFAULT_BUSINESS_HOURS;
  validateBusinessHours(hours);
  return hours;
}

function validateTimeline(timeline: PullRequestReviewTimeline, now: number): void {
  if (typeof timeline.prId !== "string" || timeline.prId.length === 0) {
    throw new TypeError("prId must be a non-empty string");
  }
  const pr = JSON.stringify(timeline.prId);
  for (const event of timeline.events) {
    if (!EVENT_KINDS.has(event.kind)) {
      throw new TypeError(`Invalid event kind for PR ${pr}: ${JSON.stringify(event.kind)}`);
    }
    if (!Number.isFinite(event.at)) {
      throw new RangeError(`Invalid event time for PR ${pr}: ${event.at}`);
    }
    if (event.at > now) {
      throw new RangeError(`Event for PR ${pr} at ${event.at} is after the reference clock ${now}`);
    }
  }
}

/**
 * Counts the milliseconds of [startMs, endMs) that fall inside the business
 * windows. Returns 0 when endMs <= startMs.
 */
export function businessMsBetween(
  startMs: number,
  endMs: number,
  hours: BusinessHours = DEFAULT_BUSINESS_HOURS,
): number {
  validateBusinessHours(hours);
  if (endMs <= startMs) return 0;
  const offsetMs = (hours.utcOffsetMinutes ?? 0) * 60_000;
  const localStart = startMs + offsetMs;
  const localEnd = endMs + offsetMs;
  const workDays = new Set(hours.days);

  let total = 0;
  for (let day = Math.floor(localStart / DAY_MS); day * DAY_MS < localEnd; day += 1) {
    const weekday = (((day + EPOCH_WEEKDAY) % 7) + 7) % 7;
    if (!workDays.has(weekday)) continue;
    const windowStart = day * DAY_MS + hours.startHour * HOUR_MS;
    const windowEnd = day * DAY_MS + hours.endHour * HOUR_MS;
    total += Math.max(0, Math.min(windowEnd, localEnd) - Math.max(windowStart, localStart));
  }
  return total;
}

/** Nearest-rank percentile over an ascending, non-empty list. */
function percentile(sorted: readonly number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

function summarizeDurations(durationsMs: readonly number[]): DurationSummary | null {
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
 * Computes the review SLA report of a single PR. Events are ordered by time
 * (ties keep their input order). The SLA clock starts at the first review
 * request; the first non-author review after it is the first response. After
 * that, each revision opens a round that the next non-author review closes;
 * further revisions inside an open round do not start a new one.
 */
export function computeReviewSla(
  timeline: PullRequestReviewTimeline,
  options: ReviewSlaOptions,
): ReviewSlaReport {
  const hours = validateOptions(options);
  validateTimeline(timeline, options.now);
  const events = timeline.events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index)
    .map(({ event }) => event);
  const isReview = (event: ReviewEvent): boolean =>
    event.kind === "reviewed" && event.actor !== timeline.author;

  const requestIndex = events.findIndex((event) => event.kind === "review_requested");
  if (requestIndex === -1) {
    return {
      prId: timeline.prId,
      requestedAt: null,
      firstResponseAt: null,
      waitMs: null,
      awaitingFirstResponse: false,
      firstResponseBreached: false,
      revisionRounds: [],
    };
  }

  const requestedAt = events[requestIndex].at;
  const responseIndex = events.findIndex((event, i) => i > requestIndex && isReview(event));
  const firstResponseAt = responseIndex === -1 ? null : events[responseIndex].at;
  const waitMs = businessMsBetween(requestedAt, firstResponseAt ?? options.now, hours);

  const revisionRounds: RevisionRound[] = [];
  if (responseIndex !== -1) {
    let openSince: number | null = null;
    for (const event of events.slice(responseIndex + 1)) {
      if (event.kind === "revised" && openSince === null) {
        openSince = event.at;
      } else if (isReview(event) && openSince !== null) {
        revisionRounds.push({
          revisedAt: openSince,
          respondedAt: event.at,
          latencyMs: businessMsBetween(openSince, event.at, hours),
        });
        openSince = null;
      }
    }
    if (openSince !== null) {
      revisionRounds.push({
        revisedAt: openSince,
        respondedAt: null,
        latencyMs: businessMsBetween(openSince, options.now, hours),
      });
    }
  }

  return {
    prId: timeline.prId,
    requestedAt,
    firstResponseAt,
    waitMs,
    awaitingFirstResponse: firstResponseAt === null,
    firstResponseBreached: waitMs > options.firstResponseSlaMs,
    revisionRounds,
  };
}

/**
 * Computes SLA reports for every timeline and aggregates them into a team
 * summary. Duplicate prIds throw.
 */
export function summarizeTeamSla(
  timelines: readonly PullRequestReviewTimeline[],
  options: ReviewSlaOptions,
): TeamSlaSummary {
  const seenPrIds = new Set<string>();
  const reports: ReviewSlaReport[] = [];
  for (const timeline of timelines) {
    const report = computeReviewSla(timeline, options);
    if (seenPrIds.has(report.prId)) {
      throw new Error(`Duplicate timeline for PR ${JSON.stringify(report.prId)}`);
    }
    seenPrIds.add(report.prId);
    reports.push(report);
  }
  reports.sort((a, b) => compareCodeUnits(a.prId, b.prId));

  const tracked = reports.filter((r) => r.requestedAt !== null);
  const breachedPrs = tracked.filter((r) => r.firstResponseBreached).length;
  const rounds = reports.flatMap((r) => r.revisionRounds);
  const completedRounds = rounds.filter((round) => round.respondedAt !== null);

  return {
    totalPrs: reports.length,
    trackedPrs: tracked.length,
    respondedPrs: tracked.filter((r) => !r.awaitingFirstResponse).length,
    awaitingPrs: tracked.filter((r) => r.awaitingFirstResponse).length,
    breachedPrs,
    breachRate: tracked.length === 0 ? 0 : breachedPrs / tracked.length,
    wait: summarizeDurations(tracked.map((r) => r.waitMs ?? 0)),
    revisionRoundCount: rounds.length,
    openRevisionRounds: rounds.length - completedRounds.length,
    revisionLatency: summarizeDurations(completedRounds.map((round) => round.latencyMs)),
    reports,
  };
}
