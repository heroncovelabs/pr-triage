// Deterministic review turnaround tracking against a single SLA.
//
// Each review carries the time it was requested and, once answered, the time
// of the response. Timestamps are epoch milliseconds or ISO-8601 strings.
//
// Rules:
//   - Turnaround is `respondedAt - requestedAt` in minutes (plain arithmetic,
//     no business-hour skipping). A response before its request throws.
//   - A review breaches when its turnaround is strictly greater than the SLA,
//     so a response exactly on the SLA is not a breach.
//   - A review is at risk when it has not breached but its turnaround reached
//     `atRiskRatio * slaMinutes` (default ratio 0.8).
//   - An unanswered review is measured against `options.now` when given and
//     classified like an answered one; without `now` its status is "pending"
//     and its turnaround is null.
//   - Records are ordered by request time, then by id (code unit order).
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export type Timestamp = number | string;

export interface ReviewTurnaroundInput {
  /** Unique identifier of the review. Duplicate ids throw. */
  id: string;
  /** When the review was requested. */
  requestedAt: Timestamp;
  /** When the review was answered; null/undefined while unanswered. */
  respondedAt?: Timestamp | null;
}

export interface ReviewSlaOptions {
  /** Reference clock used to measure unanswered reviews; a clock before the request counts as 0 minutes. */
  now?: Timestamp;
  /** Fraction of the SLA from which a review counts as at risk, 0 < ratio <= 1. Default 0.8. */
  atRiskRatio?: number;
}

export type ReviewSlaStatus = "met" | "at_risk" | "breached" | "pending";

export interface ReviewSlaRecord {
  id: string;
  /** Request time in epoch milliseconds. */
  requestedAt: number;
  /** Response time in epoch milliseconds, or null while unanswered. */
  respondedAt: number | null;
  responded: boolean;
  /** Minutes until the response (or until `now`); null when unmeasurable. */
  turnaroundMinutes: number | null;
  slaMinutes: number;
  status: ReviewSlaStatus;
}

export interface ReviewSlaCounts {
  total: number;
  met: number;
  atRisk: number;
  breached: number;
  pending: number;
}

export const DEFAULT_AT_RISK_RATIO = 0.8;

const MS_PER_MINUTE = 60_000;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toEpochMs(value: Timestamp, name: string): number {
  const ms = typeof value === "string" ? Date.parse(value) : value;
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new RangeError(`${name} must be a finite epoch-ms number or ISO-8601 string, got ${String(value)}`);
  }
  return ms;
}

function classify(turnaroundMinutes: number | null, slaMinutes: number, atRiskRatio: number): ReviewSlaStatus {
  if (turnaroundMinutes === null) return "pending";
  if (turnaroundMinutes > slaMinutes) return "breached";
  if (turnaroundMinutes >= slaMinutes * atRiskRatio) return "at_risk";
  return "met";
}

/**
 * Tracks each review's turnaround against `slaMinutes` and returns one record
 * per review, sorted by request time then id. Inputs are treated as read-only.
 */
export function trackReviewSlaTurnaround(
  reviews: readonly ReviewTurnaroundInput[],
  slaMinutes: number,
  options: ReviewSlaOptions = {},
): ReviewSlaRecord[] {
  if (!Array.isArray(reviews)) {
    throw new TypeError("reviews must be an array");
  }
  if (typeof slaMinutes !== "number" || !Number.isFinite(slaMinutes) || slaMinutes <= 0) {
    throw new RangeError(`slaMinutes must be a finite number > 0, got ${String(slaMinutes)}`);
  }
  const atRiskRatio = options.atRiskRatio ?? DEFAULT_AT_RISK_RATIO;
  if (typeof atRiskRatio !== "number" || !(atRiskRatio > 0 && atRiskRatio <= 1)) {
    throw new RangeError(`options.atRiskRatio must be in (0, 1], got ${String(atRiskRatio)}`);
  }
  const now = options.now === undefined ? null : toEpochMs(options.now, "options.now");

  const seenIds = new Set<string>();
  const records = reviews.map((review, index): ReviewSlaRecord => {
    const label = `reviews[${index}]`;
    if (review === null || typeof review !== "object") {
      throw new TypeError(`${label} must be an object`);
    }
    if (typeof review.id !== "string" || review.id.length === 0) {
      throw new TypeError(`${label}.id must be a non-empty string`);
    }
    if (seenIds.has(review.id)) {
      throw new Error(`Duplicate review id: ${JSON.stringify(review.id)}`);
    }
    seenIds.add(review.id);

    const requestedAt = toEpochMs(review.requestedAt, `${label}.requestedAt`);
    const respondedAt =
      review.respondedAt === undefined || review.respondedAt === null
        ? null
        : toEpochMs(review.respondedAt, `${label}.respondedAt`);
    if (respondedAt !== null && respondedAt < requestedAt) {
      throw new RangeError(`${label}.respondedAt is before requestedAt`);
    }

    const endAt = respondedAt ?? now;
    const turnaroundMinutes =
      endAt === null ? null : Math.max(0, endAt - requestedAt) / MS_PER_MINUTE;
    return {
      id: review.id,
      requestedAt,
      respondedAt,
      responded: respondedAt !== null,
      turnaroundMinutes,
      slaMinutes,
      status: classify(turnaroundMinutes, slaMinutes, atRiskRatio),
    };
  });

  return records.sort((a, b) => a.requestedAt - b.requestedAt || compareCodeUnits(a.id, b.id));
}

/** Counts records by SLA status. */
export function countReviewSlaStatuses(records: readonly ReviewSlaRecord[]): ReviewSlaCounts {
  const counts: ReviewSlaCounts = { total: records.length, met: 0, atRisk: 0, breached: 0, pending: 0 };
  for (const record of records) {
    if (record.status === "met") counts.met += 1;
    else if (record.status === "at_risk") counts.atRisk += 1;
    else if (record.status === "breached") counts.breached += 1;
    else counts.pending += 1;
  }
  return counts;
}
