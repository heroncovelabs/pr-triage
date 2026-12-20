// Deterministic escalation schedule for stale pull requests.
//
// A pull request's idle time (time since its last activity) is measured
// against three injected idle-day thresholds. Each threshold it has reached
// yields one escalation action, aimed at people drawn from the reviewer roster
// of the team that owns the PR:
//
//   remind-reviewers -> the PR's requested reviewers (or, if none, the roster)
//   add-reviewer     -> one roster reviewer not yet on the PR, rotated by PR number
//   notify-lead      -> the roster's leads
//
// The PR author is never targeted. Actions without any target are skipped.
//
// The reference clock is explicit: callers pass `now`. This module has zero
// runtime dependencies, performs no I/O and never mutates its inputs. The same
// input always produces the same output.

/** Epoch milliseconds or an ISO-8601 date string. */
export type Timestamp = number | string;

export interface StalePull {
  number: number;
  author: string;
  /** Key into `options.rosters`. */
  team: string;
  lastActivityAt: Timestamp;
  requestedReviewers?: readonly string[];
  draft?: boolean;
}

export interface ReviewerRoster {
  reviewers: readonly string[];
  leads: readonly string[];
}

export interface EscalationThresholds {
  /** Idle days before reviewers are reminded. */
  remindDays: number;
  /** Idle days before a roster reviewer is added. */
  addReviewerDays: number;
  /** Idle days before team leads are notified. */
  notifyLeadDays: number;
}

export interface StalePrEscalationOptions {
  now: Timestamp;
  thresholds: EscalationThresholds;
  rosters: Readonly<Record<string, ReviewerRoster>>;
  /** Whether draft PRs are excluded (default true). */
  skipDrafts?: boolean;
}

export type EscalationKind = "remind-reviewers" | "add-reviewer" | "notify-lead";

export interface EscalationAction {
  pullNumber: number;
  kind: EscalationKind;
  /** Logins to contact, sorted and de-duplicated. */
  targets: string[];
  /** Whole days since the PR's last activity. */
  idleDays: number;
  /** ISO-8601 instant at which this action became due. */
  dueAt: string;
}

const DAY_MS = 86_400_000;

const KIND_ORDER: readonly EscalationKind[] = ["remind-reviewers", "add-reviewer", "notify-lead"];

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedUnique(logins: readonly string[], exclude: string): string[] {
  return [...new Set(logins)].filter((login) => login !== exclude).sort(compareCodeUnits);
}

function toEpochMs(value: Timestamp, field: string): number {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid ${field}: ${JSON.stringify(value)}`);
  }
  return ms;
}

function thresholdDays(thresholds: EscalationThresholds): Record<EscalationKind, number> {
  const days: Record<EscalationKind, number> = {
    "remind-reviewers": thresholds.remindDays,
    "add-reviewer": thresholds.addReviewerDays,
    "notify-lead": thresholds.notifyLeadDays,
  };
  KIND_ORDER.forEach((kind, index) => {
    const value = days[kind];
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`Invalid threshold for ${kind}: ${value}`);
    }
    if (index > 0 && value <= days[KIND_ORDER[index - 1]]) {
      throw new RangeError("thresholds must be strictly increasing: remind < addReviewer < notifyLead");
    }
  });
  return days;
}

function targetsFor(kind: EscalationKind, pull: StalePull, roster: ReviewerRoster): string[] {
  const requested = sortedUnique(pull.requestedReviewers ?? [], pull.author);
  switch (kind) {
    case "remind-reviewers":
      return requested.length > 0 ? requested : sortedUnique(roster.reviewers, pull.author);
    case "add-reviewer": {
      const candidates = sortedUnique(roster.reviewers, pull.author).filter((login) => !requested.includes(login));
      return candidates.length > 0 ? [candidates[pull.number % candidates.length]] : [];
    }
    case "notify-lead":
      return sortedUnique(roster.leads, pull.author);
  }
}

/**
 * Plans escalation actions for stale PRs as of `options.now`. Every threshold
 * a PR's idle time has reached produces one action, so a long-idle PR gets
 * the whole ladder up to its current step.
 *
 * Actions are ordered by idle time descending, then PR number ascending, then
 * ladder step (remind, add reviewer, notify lead). Drafts are skipped unless
 * `skipDrafts` is false. Duplicate PR numbers, unknown teams, invalid
 * thresholds and activity after `now` throw.
 */
export function planStalePrEscalations(
  pulls: readonly StalePull[],
  options: StalePrEscalationOptions,
): EscalationAction[] {
  const nowMs = toEpochMs(options.now, "now");
  const days = thresholdDays(options.thresholds);
  const skipDrafts = options.skipDrafts ?? true;

  const seen = new Set<number>();
  const planned: { action: EscalationAction; idleMs: number; step: number }[] = [];
  for (const pull of pulls) {
    if (!Number.isInteger(pull.number) || pull.number <= 0) {
      throw new RangeError(`Invalid pull number: ${pull.number}`);
    }
    if (seen.has(pull.number)) {
      throw new Error(`Duplicate pull request #${pull.number}`);
    }
    seen.add(pull.number);
    if (!Object.prototype.hasOwnProperty.call(options.rosters, pull.team)) {
      throw new Error(`No reviewer roster for team ${JSON.stringify(pull.team)} (PR #${pull.number})`);
    }
    const roster = options.rosters[pull.team];
    const activityMs = toEpochMs(pull.lastActivityAt, `lastActivityAt for PR #${pull.number}`);
    if (activityMs > nowMs) {
      throw new RangeError(`lastActivityAt for PR #${pull.number} is after now`);
    }
    if (skipDrafts && pull.draft === true) continue;

    const idleMs = nowMs - activityMs;
    KIND_ORDER.forEach((kind, step) => {
      const thresholdMs = days[kind] * DAY_MS;
      if (idleMs < thresholdMs) return;
      const targets = targetsFor(kind, pull, roster);
      if (targets.length === 0) return;
      planned.push({
        action: {
          pullNumber: pull.number,
          kind,
          targets,
          idleDays: Math.floor(idleMs / DAY_MS),
          dueAt: new Date(activityMs + thresholdMs).toISOString(),
        },
        idleMs,
        step,
      });
    });
  }

  return planned
    .sort((a, b) => b.idleMs - a.idleMs || a.action.pullNumber - b.action.pullNumber || a.step - b.step)
    .map(({ action }) => action);
}
