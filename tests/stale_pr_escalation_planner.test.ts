import { describe, expect, it } from "vitest";
import {
  planStalePrEscalations,
  type EscalationAction,
  type StalePrEscalationOptions,
  type StalePull,
} from "../src/stale_pr_escalation_planner.js";

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 0, 31);

const OPTIONS: StalePrEscalationOptions = {
  now: NOW,
  thresholds: { remindDays: 2, addReviewerDays: 5, notifyLeadDays: 10 },
  rosters: {
    core: { reviewers: ["carol", "alice", "bob"], leads: ["lena"] },
    docs: { reviewers: [], leads: [] },
  },
};

function pull(number: number, idleDays: number, extra: Partial<StalePull> = {}): StalePull {
  return {
    number,
    author: "zed",
    team: "core",
    lastActivityAt: NOW - idleDays * DAY_MS,
    ...extra,
  };
}

function summary(actions: EscalationAction[]): [number, string, string[]][] {
  return actions.map((a) => [a.pullNumber, a.kind, a.targets]);
}

describe("planStalePrEscalations", () => {
  it("emits every reached step for each stale PR with targets from the roster", () => {
    const actions = planStalePrEscalations(
      [pull(1, 2, { requestedReviewers: ["bob"] }), pull(2, 5, { requestedReviewers: ["bob"] }), pull(3, 10)],
      OPTIONS,
    );
    expect(summary(actions)).toEqual([
      [3, "remind-reviewers", ["alice", "bob", "carol"]],
      [3, "add-reviewer", ["alice"]],
      [3, "notify-lead", ["lena"]],
      [2, "remind-reviewers", ["bob"]],
      [2, "add-reviewer", ["alice"]],
      [1, "remind-reviewers", ["bob"]],
    ]);
  });

  it("reports idle days and the instant each action became due", () => {
    const [remind, add] = planStalePrEscalations([pull(7, 6.5, { requestedReviewers: ["alice"] })], OPTIONS);
    const activity = NOW - 6.5 * DAY_MS;
    expect(remind).toEqual({
      pullNumber: 7,
      kind: "remind-reviewers",
      targets: ["alice"],
      idleDays: 6,
      dueAt: new Date(activity + 2 * DAY_MS).toISOString(),
    });
    expect(add.dueAt).toBe(new Date(activity + 5 * DAY_MS).toISOString());
  });

  it("returns nothing for PRs below the first threshold", () => {
    expect(planStalePrEscalations([pull(1, 0), pull(2, 1.99)], OPTIONS)).toEqual([]);
    expect(planStalePrEscalations([], OPTIONS)).toEqual([]);
  });

  it("treats thresholds as inclusive", () => {
    expect(summary(planStalePrEscalations([pull(1, 10)], OPTIONS)).map(([, kind]) => kind)).toEqual([
      "remind-reviewers",
      "add-reviewer",
      "notify-lead",
    ]);
  });

  it("orders by idle time descending, then PR number, then ladder step", () => {
    const actions = planStalePrEscalations([pull(9, 3), pull(4, 3), pull(5, 8)], OPTIONS);
    expect(actions.map((a) => [a.pullNumber, a.kind])).toEqual([
      [5, "remind-reviewers"],
      [5, "add-reviewer"],
      [4, "remind-reviewers"],
      [9, "remind-reviewers"],
    ]);
  });

  it("never targets the author and de-duplicates reviewers", () => {
    const actions = planStalePrEscalations(
      [pull(1, 10, { author: "lena", requestedReviewers: ["bob", "lena", "bob"] })],
      OPTIONS,
    );
    expect(summary(actions)).toEqual([
      [1, "remind-reviewers", ["bob"]],
      [1, "add-reviewer", ["carol"]],
    ]);
  });

  it("rotates the added reviewer by PR number among unrequested roster members", () => {
    const picks = [3, 4, 5].map((n) => planStalePrEscalations([pull(n, 5)], OPTIONS)[1].targets[0]);
    expect(picks).toEqual(["alice", "bob", "carol"]);
  });

  it("skips actions that have nobody to contact", () => {
    expect(planStalePrEscalations([pull(1, 30, { team: "docs" })], OPTIONS)).toEqual([]);
    const actions = planStalePrEscalations(
      [pull(2, 5, { requestedReviewers: ["alice", "bob", "carol"] })],
      OPTIONS,
    );
    expect(actions.map((a) => a.kind)).toEqual(["remind-reviewers"]);
  });

  it("skips drafts by default and includes them when skipDrafts is false", () => {
    const pulls = [pull(1, 3, { draft: true })];
    expect(planStalePrEscalations(pulls, OPTIONS)).toEqual([]);
    expect(planStalePrEscalations(pulls, { ...OPTIONS, skipDrafts: false })).toHaveLength(1);
  });

  it("accepts ISO timestamps", () => {
    const actions = planStalePrEscalations(
      [pull(1, 0, { lastActivityAt: "2026-01-28T00:00:00Z" })],
      { ...OPTIONS, now: "2026-01-31T00:00:00Z" },
    );
    expect(actions.map((a) => [a.kind, a.idleDays])).toEqual([["remind-reviewers", 3]]);
  });

  it("is deterministic and does not mutate inputs", () => {
    const pulls = [pull(2, 12, { requestedReviewers: ["carol", "alice"] }), pull(1, 12)];
    const snapshot = JSON.stringify({ pulls, OPTIONS });
    const first = planStalePrEscalations(pulls, OPTIONS);
    const second = planStalePrEscalations([...pulls].reverse(), OPTIONS);
    expect(second).toEqual(first);
    expect(JSON.stringify({ pulls, OPTIONS })).toBe(snapshot);
  });

  it("rejects invalid input", () => {
    expect(() => planStalePrEscalations([pull(1, 1), pull(1, 2)], OPTIONS)).toThrow(/Duplicate/);
    expect(() => planStalePrEscalations([pull(0, 1)], OPTIONS)).toThrow(RangeError);
    expect(() => planStalePrEscalations([pull(1, 1, { team: "ops" })], OPTIONS)).toThrow(/roster/);
    expect(() => planStalePrEscalations([pull(1, 1, { team: "toString" })], OPTIONS)).toThrow(/roster/);
    expect(() => planStalePrEscalations([pull(1, -1)], OPTIONS)).toThrow(/after now/);
    expect(() => planStalePrEscalations([pull(1, 0, { lastActivityAt: "nope" })], OPTIONS)).toThrow(RangeError);
    expect(() => planStalePrEscalations([], { ...OPTIONS, now: "nope" })).toThrow(RangeError);
    expect(() =>
      planStalePrEscalations([], { ...OPTIONS, thresholds: { remindDays: 5, addReviewerDays: 5, notifyLeadDays: 10 } }),
    ).toThrow(/strictly increasing/);
    expect(() =>
      planStalePrEscalations([], { ...OPTIONS, thresholds: { remindDays: -1, addReviewerDays: 5, notifyLeadDays: 10 } }),
    ).toThrow(RangeError);
  });
});
