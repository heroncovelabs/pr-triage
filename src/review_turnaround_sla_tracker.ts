// Deterministic review turnaround SLA tracking with per-team thresholds.
//
// A review request ("review") carries the team responsible for it and two
// epoch-millisecond timestamps: `requestedAt`, when the review was asked for,
// and `completedAt`, when it finished. `null` (or `undefined`) for
// `completedAt` marks a review that is still pending and is measured against
// the reference clock `options.now`.
//
// Rules:
//   - Elapsed time is `(completedAt ?? now) - requestedAt` in minutes: a plain
//     arithmetic conversion, with no business-hour or weekend skipping. It is
//     never negative; a completion earlier than its request counts as 0.
//   - Each review uses the SLA threshold (in minutes) configured for its team
//     in `options.slaMinutesByTeam` (own properties only). A team without a
//     configured threshold falls back to `options.defaultSlaMinutes`, which
//     itself defaults to 60. A team whose threshold is `null` is untracked:
//     the review's `slaMinutes` and `breached` are both `null`.
//   - A review breaches when its elapsed minutes are strictly greater than its
//     threshold, so a review that finishes exactly on the threshold has not
//     breached. Pending reviews are compared the same way against `now`.
//   - Entries are ordered by review id (UTF-16 code unit comparison, i.e.
//     plain `<`), regardless of input order.
//   - The summary is derived only from the entries and is deterministic.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export interface ReviewRequest {
  /** Unique identifier of the review request. Duplicate ids throw. */
  id: string;
  /** Team the review belongs to; selects the SLA threshold. */
  team: string;
  /** Epoch milliseconds when the review was requested. */
  requestedAt: number;
  /** Epoch milliseconds when the review completed; null/undefined while pending. */
  completedAt?: number | null;
}

export interface TurnaroundSlaOptions {
  /**
   * Reference clock in epoch milliseconds. Pending reviews are measured up to
   * this instant. When omitted, the latest timestamp present in the input is
   * used (or 0 when the input is empty).
   */
  now?: number;
  /** SLA threshold in minutes for a team not found in `slaMinutesByTeam`. Default 60. */
  defaultSlaMinutes?: number;
  /**
   * Per-team SLA thresholds in minutes. A `null` value marks the team as
   * untracked: its reviews report `slaMinutes: null` and `breached: null`.
   */
  slaMinutesByTeam?: Readonly<Record<string, number | null | undefined>>;
}

export interface TurnaroundEntry {
  /** Id of the review, as given. */
  reviewId: string;
  team: string;
  requestedAt: number;
  /** Completion time, or null while the review is pending. */
  completedAt: number | null;
  pending: boolean;
  /** Elapsed minutes from request to completion (or to the reference clock). */
  elapsedMinutes: number;
  /** Threshold applied to this review, or null when the team is untracked. */
  slaMinutes: number | null;
  /** `elapsedMinutes > slaMinutes`; null when the team is untracked. */
  breached: boolean | null;
}

export interface TurnaroundTeamSummary {
  team: string;
  /** Reviews of the team that have a threshold. */
  trackedCount: number;
  /** Reviews of the team that breached; always 0 for an untracked team. */
  breachedCount: number;
  /** Reviews of the team that are still pending. */
  pendingCount: number;
  /** Threshold of the team, or null for an untracked team. */
  thresholdMinutes: number | null;
  /** Mean elapsed minutes across all reviews of the team; null when it has none. */
  avgElapsedMinutes: number | null;
  /** Highest elapsed minutes across all reviews of the team; null when it has none. */
  maxElapsedMinutes: number | null;
  /** Fraction of tracked reviews that breached, from 0 to 1; 0 for untracked teams. */
  breachRate: number;
}

export interface TurnaroundSummary {
  totalReviews: number;
  trackedReviews: number;
  /** Reviews of teams with a threshold; untracked reviews are excluded. */
  breachedReviews: number;
  pendingReviews: number;
  /** breachedReviews / trackedReviews; 0 when no review is tracked. */
  breachRate: number;
  /** Mean elapsed minutes across all reviews; null when there are none. */
  avgElapsedMinutes: number | null;
  /** Highest elapsed minutes across all reviews; null when there are none. */
  maxElapsedMinutes: number | null;
  /** Per-team summaries sorted by team (code unit order). */
  teams: TurnaroundTeamSummary[];
}

export interface TurnaroundReport {
  /** Per-review entries sorted by review id (code unit order). */
  entries: TurnaroundEntry[];
  summary: TurnaroundSummary;
}

export const DEFAULT_SLA_MINUTES = 60;

const MS_PER_MINUTE = 60_000;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateSlaMinutes(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, got ${String(value)}`);
  }
  return value;
}

function validateNow(now: unknown): number {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new RangeError(`options.now must be a finite number, got ${String(now)}`);
  }
  return now;
}

/**
 * Resolves the team threshold table. A team is present in the map only when
 * it has an explicit entry: a number is its threshold, `null` marks it
 * untracked. Absent teams fall back to the default threshold.
 */
function resolveTeamThresholds(
  options: TurnaroundSlaOptions,
): Map<string, number | null> {
  const thresholds = new Map<string, number | null>();
  const byTeam = options.slaMinutesByTeam;
  if (byTeam === undefined) return thresholds;
  if (byTeam === null || typeof byTeam !== "object" || Array.isArray(byTeam)) {
    throw new TypeError("options.slaMinutesByTeam must be an object");
  }
  for (const team of Object.keys(byTeam)) {
    if (!Object.prototype.hasOwnProperty.call(byTeam, team)) continue;
    const value = byTeam[team];
    if (value === undefined) continue;
    if (value === null) {
      thresholds.set(team, null);
    } else {
      thresholds.set(team, validateSlaMinutes(value, `options.slaMinutesByTeam[${JSON.stringify(team)}]`));
    }
  }
  return thresholds;
}

function validateReview(review: ReviewRequest, index: number): void {
  const label = `reviews[${index}]`;
  if (review === null || typeof review !== "object") {
    throw new TypeError(`${label} must be an object`);
  }
  if (typeof review.id !== "string" || review.id.length === 0) {
    throw new TypeError(`${label}.id must be a non-empty string`);
  }
  if (typeof review.team !== "string" || review.team.length === 0) {
    throw new TypeError(`${label}.team must be a non-empty string`);
  }
  if (typeof review.requestedAt !== "number" || !Number.isFinite(review.requestedAt)) {
    throw new RangeError(`${label}.requestedAt must be a finite number, got ${String(review.requestedAt)}`);
  }
  if (review.completedAt !== undefined && review.completedAt !== null) {
    if (typeof review.completedAt !== "number" || !Number.isFinite(review.completedAt)) {
      throw new RangeError(
        `${label}.completedAt must be a finite number or null, got ${String(review.completedAt)}`,
      );
    }
  }
}

/** Minutes from `startAt` to `endAt`; never negative. */
function minutesBetween(startAt: number, endAt: number): number {
  return Math.max(0, endAt - startAt) / MS_PER_MINUTE;
}

/**
 * Tracks review turnaround times against per-team SLA thresholds.
 *
 * Returns one entry per review (sorted by review id) with elapsed minutes,
 * the applied threshold and the breached flag, plus a deterministic aggregate
 * summary. Inputs are treated as read-only.
 */
export function trackReviewTurnaroundSla(
  reviews: readonly ReviewRequest[],
  options: TurnaroundSlaOptions = {},
): TurnaroundReport {
  if (!Array.isArray(reviews)) {
    throw new TypeError("reviews must be an array");
  }
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  const defaultSlaMinutes = validateSlaMinutes(
    options.defaultSlaMinutes ?? DEFAULT_SLA_MINUTES,
    "options.defaultSlaMinutes",
  );
  const teamThresholds = resolveTeamThresholds(options);

  const seenIds = new Set<string>();
  let latestTimestamp = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < reviews.length; index += 1) {
    const review = reviews[index];
    validateReview(review, index);
    if (seenIds.has(review.id)) {
      throw new Error(`Duplicate review id: ${JSON.stringify(review.id)}`);
    }
    seenIds.add(review.id);
    latestTimestamp = Math.max(latestTimestamp, review.requestedAt);
    if (review.completedAt !== undefined && review.completedAt !== null) {
      latestTimestamp = Math.max(latestTimestamp, review.completedAt);
    }
  }
  const now =
    options.now === undefined
      ? reviews.length === 0
        ? 0
        : latestTimestamp
      : validateNow(options.now);

  const entries: TurnaroundEntry[] = reviews.map((review) => {
    const pending = review.completedAt === undefined || review.completedAt === null;
    const completedAt: number | null = pending ? null : (review.completedAt as number);
    const elapsedMinutes = minutesBetween(
      review.requestedAt,
      completedAt === null ? now : completedAt,
    );
    const configured = teamThresholds.get(review.team);
    const slaMinutes =
      teamThresholds.has(review.team) && configured !== undefined ? configured : defaultSlaMinutes;
    return {
      reviewId: review.id,
      team: review.team,
      requestedAt: review.requestedAt,
      completedAt,
      pending,
      elapsedMinutes,
      slaMinutes,
      breached: slaMinutes === null ? null : elapsedMinutes > slaMinutes,
    };
  });
  entries.sort((a, b) => compareCodeUnits(a.reviewId, b.reviewId));

  const trackedEntries = entries.filter((entry) => entry.slaMinutes !== null);
  const breachedReviews = trackedEntries.filter((entry) => entry.breached === true).length;

  let elapsedSum = 0;
  let maxElapsedMinutes: number | null = null;
  for (const entry of entries) {
    elapsedSum += entry.elapsedMinutes;
    if (maxElapsedMinutes === null || entry.elapsedMinutes > maxElapsedMinutes) {
      maxElapsedMinutes = entry.elapsedMinutes;
    }
  }

  const teams = new Map<string, TurnaroundEntry[]>();
  for (const entry of entries) {
    const bucket = teams.get(entry.team);
    if (bucket === undefined) teams.set(entry.team, [entry]);
    else bucket.push(entry);
  }

  const teamSummaries: TurnaroundTeamSummary[] = [...teams.keys()]
    .sort(compareCodeUnits)
    .map((team) => {
      const teamEntries = teams.get(team) as TurnaroundEntry[];
      const teamTracked = teamEntries.filter((entry) => entry.slaMinutes !== null);
      const teamBreached = teamTracked.filter((entry) => entry.breached === true).length;
      let teamSum = 0;
      let teamMax = teamEntries[0].elapsedMinutes;
      for (const entry of teamEntries) {
        teamSum += entry.elapsedMinutes;
        if (entry.elapsedMinutes > teamMax) teamMax = entry.elapsedMinutes;
      }
      return {
        team,
        trackedCount: teamTracked.length,
        breachedCount: teamBreached,
        pendingCount: teamEntries.filter((entry) => entry.pending).length,
        thresholdMinutes: teamTracked.length === 0 ? null : teamTracked[0].slaMinutes,
        avgElapsedMinutes: teamSum / teamEntries.length,
        maxElapsedMinutes: teamMax,
        breachRate: teamTracked.length === 0 ? 0 : teamBreached / teamTracked.length,
      };
    });

  const summary: TurnaroundSummary = {
    totalReviews: entries.length,
    trackedReviews: trackedEntries.length,
    breachedReviews,
    pendingReviews: entries.filter((entry) => entry.pending).length,
    breachRate: trackedEntries.length === 0 ? 0 : breachedReviews / trackedEntries.length,
    avgElapsedMinutes: entries.length === 0 ? null : elapsedSum / entries.length,
    maxElapsedMinutes,
    teams: teamSummaries,
  };

  return { entries, summary };
}
