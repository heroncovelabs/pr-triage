// Deterministic escalation planning for stale pull requests.
//
// Each open pull request is placed on an escalation ladder by how long it has
// been idle (time since its last activity). Old PRs and PRs carrying urgent
// labels climb extra steps; PRs carrying exempt labels, and drafts by default,
// are never escalated. The result is an escalation queue ordered from the most
// to the least pressing PR.
//
// The reference clock is explicit: callers pass `asOf`. This module has zero
// runtime dependencies, performs no I/O and never mutates its inputs. The same
// input always produces the same output.

/** Epoch milliseconds or an ISO-8601 date string. */
export type Timestamp = number | string;

export interface StalePullRequest {
  id: string;
  createdAt: Timestamp;
  lastActivityAt: Timestamp;
  labels?: readonly string[];
  draft?: boolean;
}

export interface EscalationLevel {
  /** Unique name of the step, e.g. "nudge-author". */
  name: string;
  /** Minimum idle days before this step applies. */
  idleDays: number;
}

export interface StalenessEscalationOptions {
  /** Escalation ladder with strictly increasing idleDays; defaults to DEFAULT_ESCALATION_LEVELS. */
  levels?: readonly EscalationLevel[];
  /** PRs at least this many days old climb one extra step; omit to disable. */
  ageBoostDays?: number;
  /** Labels that add one extra step (case-insensitive). */
  urgentLabels?: readonly string[];
  /** Labels that exclude a PR from escalation (case-insensitive). */
  exemptLabels?: readonly string[];
  /** Whether draft PRs are excluded (default true). */
  skipDrafts?: boolean;
}

export type EscalationReason = "idle" | "age" | "urgent-label";

export interface EscalationPlan {
  prId: string;
  /** 1-based position of the step on the ladder. */
  level: number;
  levelName: string;
  /** Whole days since the last activity. */
  idleDays: number;
  /** Whole days since the PR was created. */
  ageDays: number;
  /** Why the PR reached its level, in the order the steps were applied. */
  reasons: EscalationReason[];
}

export const DEFAULT_ESCALATION_LEVELS: readonly EscalationLevel[] = [
  { name: "nudge-author", idleDays: 3 },
  { name: "ping-reviewers", idleDays: 7 },
  { name: "notify-team-lead", idleDays: 14 },
  { name: "close-candidate", idleDays: 30 },
];

export const DEFAULT_URGENT_LABELS: readonly string[] = ["priority:high", "security"];
export const DEFAULT_EXEMPT_LABELS: readonly string[] = ["on-hold", "do-not-escalate"];

const DAY_MS = 86_400_000;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase();
}

function toEpochMs(value: Timestamp, field: string): number {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid ${field}: ${JSON.stringify(value)}`);
  }
  return ms;
}

function validateLevels(levels: readonly EscalationLevel[]): void {
  if (levels.length === 0) {
    throw new RangeError("levels must not be empty");
  }
  const names = new Set<string>();
  levels.forEach((level, index) => {
    if (typeof level.name !== "string" || level.name.length === 0) {
      throw new TypeError("level name must be a non-empty string");
    }
    if (names.has(level.name)) {
      throw new Error(`Duplicate escalation level ${JSON.stringify(level.name)}`);
    }
    names.add(level.name);
    if (!Number.isFinite(level.idleDays) || level.idleDays < 0) {
      throw new RangeError(`Invalid idleDays for level ${JSON.stringify(level.name)}: ${level.idleDays}`);
    }
    if (index > 0 && level.idleDays <= levels[index - 1].idleDays) {
      throw new RangeError("level idleDays must be strictly increasing");
    }
  });
}

/**
 * Plans escalation steps for stale PRs as of `asOf`. A PR is stale once its
 * idle time reaches the first ladder step; it then sits on the highest step
 * its idle time reaches, plus one step for age (when `ageBoostDays` is set and
 * reached) and one for carrying an urgent label, capped at the top step.
 * Non-stale, exempt-labelled and (by default) draft PRs are left out.
 *
 * The queue is sorted by level descending, then idle time descending, then
 * age descending, then prId. Duplicate prIds and activity before creation or
 * after `asOf` throw.
 */
export function planStalenessEscalations(
  pullRequests: readonly StalePullRequest[],
  asOf: Timestamp,
  options: StalenessEscalationOptions = {},
): EscalationPlan[] {
  const asOfMs = toEpochMs(asOf, "asOf");
  const levels = options.levels ?? DEFAULT_ESCALATION_LEVELS;
  validateLevels(levels);
  const { ageBoostDays } = options;
  if (ageBoostDays !== undefined && (!Number.isFinite(ageBoostDays) || ageBoostDays < 0)) {
    throw new RangeError(`Invalid ageBoostDays: ${ageBoostDays}`);
  }
  const urgentLabels = new Set((options.urgentLabels ?? DEFAULT_URGENT_LABELS).map(normalizeLabel));
  const exemptLabels = new Set((options.exemptLabels ?? DEFAULT_EXEMPT_LABELS).map(normalizeLabel));
  const skipDrafts = options.skipDrafts ?? true;

  const seenIds = new Set<string>();
  const queue: { plan: EscalationPlan; idleMs: number; ageMs: number }[] = [];
  for (const pr of pullRequests) {
    if (typeof pr.id !== "string" || pr.id.length === 0) {
      throw new TypeError("PR id must be a non-empty string");
    }
    const id = JSON.stringify(pr.id);
    if (seenIds.has(pr.id)) {
      throw new Error(`Duplicate pull request ${id}`);
    }
    seenIds.add(pr.id);
    const createdMs = toEpochMs(pr.createdAt, `createdAt for PR ${id}`);
    const activityMs = toEpochMs(pr.lastActivityAt, `lastActivityAt for PR ${id}`);
    if (activityMs < createdMs) {
      throw new RangeError(`lastActivityAt for PR ${id} is before createdAt`);
    }
    if (activityMs > asOfMs) {
      throw new RangeError(`lastActivityAt for PR ${id} is after asOf`);
    }

    const labels = new Set((pr.labels ?? []).map(normalizeLabel));
    if (skipDrafts && pr.draft === true) continue;
    if ([...labels].some((label) => exemptLabels.has(label))) continue;

    const idleMs = asOfMs - activityMs;
    const ageMs = asOfMs - createdMs;
    let index = -1;
    levels.forEach((level, i) => {
      if (idleMs >= level.idleDays * DAY_MS) index = i;
    });
    if (index === -1) continue;

    const reasons: EscalationReason[] = ["idle"];
    if (ageBoostDays !== undefined && ageMs >= ageBoostDays * DAY_MS) {
      reasons.push("age");
    }
    if ([...labels].some((label) => urgentLabels.has(label))) {
      reasons.push("urgent-label");
    }
    index = Math.min(levels.length - 1, index + reasons.length - 1);

    queue.push({
      plan: {
        prId: pr.id,
        level: index + 1,
        levelName: levels[index].name,
        idleDays: Math.floor(idleMs / DAY_MS),
        ageDays: Math.floor(ageMs / DAY_MS),
        reasons,
      },
      idleMs,
      ageMs,
    });
  }

  return queue
    .sort(
      (a, b) =>
        b.plan.level - a.plan.level ||
        b.idleMs - a.idleMs ||
        b.ageMs - a.ageMs ||
        compareCodeUnits(a.plan.prId, b.plan.prId),
    )
    .map(({ plan }) => plan);
}
