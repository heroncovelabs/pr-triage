import { describe, expect, it } from "vitest";
import {
  DEFAULT_ESCALATION_LEVELS,
  planStalenessEscalations,
  type StalePullRequest,
} from "../src/pr_staleness_escalation_planner.js";

const DAY_MS = 86_400_000;
const AS_OF = Date.UTC(2026, 0, 31);

function pr(id: string, ageDays: number, idleDays: number, extra: Partial<StalePullRequest> = {}): StalePullRequest {
  return {
    id,
    createdAt: AS_OF - ageDays * DAY_MS,
    lastActivityAt: AS_OF - idleDays * DAY_MS,
    ...extra,
  };
}

describe("planStalenessEscalations", () => {
  it("places PRs on the default ladder by idle time", () => {
    const plans = planStalenessEscalations(
      [pr("a", 5, 3), pr("b", 10, 7), pr("c", 20, 14), pr("d", 40, 30), pr("e", 2, 2)],
      AS_OF,
    );
    expect(plans.map((p) => [p.prId, p.level, p.levelName])).toEqual([
      ["d", 4, "close-candidate"],
      ["c", 3, "notify-team-lead"],
      ["b", 2, "ping-reviewers"],
      ["a", 1, "nudge-author"],
    ]);
    expect(plans[0]).toEqual({
      prId: "d",
      level: 4,
      levelName: "close-candidate",
      idleDays: 30,
      ageDays: 40,
      reasons: ["idle"],
    });
  });

  it("treats a threshold as reached exactly at its boundary", () => {
    const justUnder: StalePullRequest = {
      id: "under",
      createdAt: AS_OF - 10 * DAY_MS,
      lastActivityAt: AS_OF - 3 * DAY_MS + 1,
    };
    expect(planStalenessEscalations([justUnder], AS_OF)).toEqual([]);
    expect(planStalenessEscalations([pr("exact", 10, 3)], AS_OF)).toHaveLength(1);
  });

  it("accepts ISO timestamps and reports whole days", () => {
    const plans = planStalenessEscalations(
      [{ id: "iso", createdAt: "2026-01-01T00:00:00Z", lastActivityAt: "2026-01-20T12:00:00Z" }],
      "2026-01-31T00:00:00Z",
    );
    expect(plans).toEqual([
      { prId: "iso", level: 2, levelName: "ping-reviewers", idleDays: 10, ageDays: 30, reasons: ["idle"] },
    ]);
  });

  it("boosts old PRs and urgent labels by one step each, capped at the top", () => {
    const plans = planStalenessEscalations(
      [
        pr("old", 60, 3),
        pr("urgent", 5, 3, { labels: [" Security "] }),
        pr("both", 60, 3, { labels: ["priority:high"] }),
        pr("capped", 60, 30, { labels: ["security"] }),
        pr("young", 5, 3),
      ],
      AS_OF,
      { ageBoostDays: 45 },
    );
    const byId = Object.fromEntries(plans.map((p) => [p.prId, p]));
    expect(byId.old.level).toBe(2);
    expect(byId.old.reasons).toEqual(["idle", "age"]);
    expect(byId.urgent.level).toBe(2);
    expect(byId.urgent.reasons).toEqual(["idle", "urgent-label"]);
    expect(byId.both.level).toBe(3);
    expect(byId.both.reasons).toEqual(["idle", "age", "urgent-label"]);
    expect(byId.capped.level).toBe(4);
    expect(byId.young.level).toBe(1);
  });

  it("does not boost PRs that are not stale", () => {
    const plans = planStalenessEscalations(
      [pr("fresh", 100, 1, { labels: ["security"] })],
      AS_OF,
      { ageBoostDays: 30 },
    );
    expect(plans).toEqual([]);
  });

  it("skips exempt labels and drafts by default", () => {
    const plans = planStalenessEscalations(
      [pr("held", 20, 20, { labels: ["ON-HOLD"] }), pr("draft", 20, 20, { draft: true }), pr("open", 20, 20)],
      AS_OF,
    );
    expect(plans.map((p) => p.prId)).toEqual(["open"]);
  });

  it("supports custom ladders, labels and including drafts", () => {
    const plans = planStalenessEscalations(
      [pr("draft", 5, 5, { draft: true }), pr("frozen", 5, 5, { labels: ["frozen"] }), pr("held", 5, 5, { labels: ["on-hold"] })],
      AS_OF,
      {
        levels: [
          { name: "warn", idleDays: 1 },
          { name: "page", idleDays: 10 },
        ],
        urgentLabels: ["frozen"],
        exemptLabels: [],
        skipDrafts: false,
      },
    );
    expect(plans.map((p) => [p.prId, p.levelName])).toEqual([
      ["frozen", "page"],
      ["draft", "warn"],
      ["held", "warn"],
    ]);
  });

  it("breaks ties by idle time, then age, then id", () => {
    const plans = planStalenessEscalations(
      [pr("z", 10, 8), pr("y", 12, 8), pr("x", 12, 8), pr("w", 9, 9)],
      AS_OF,
    );
    expect(plans.map((p) => p.prId)).toEqual(["w", "x", "y", "z"]);
  });

  it("is deterministic regardless of input order and does not mutate inputs", () => {
    const input = [pr("b", 10, 7), pr("a", 10, 7, { labels: ["Security"] }), pr("c", 50, 31)];
    const snapshot = structuredClone(input);
    const forward = planStalenessEscalations(input, AS_OF);
    const reversed = planStalenessEscalations([...input].reverse(), AS_OF);
    expect(reversed).toEqual(forward);
    expect(input).toEqual(snapshot);
    expect(DEFAULT_ESCALATION_LEVELS).toHaveLength(4);
  });

  it("returns an empty queue for no pull requests", () => {
    expect(planStalenessEscalations([], AS_OF)).toEqual([]);
  });

  it("rejects invalid inputs", () => {
    expect(() => planStalenessEscalations([], "not a date")).toThrow(RangeError);
    expect(() => planStalenessEscalations([pr("a", 5, 3), pr("a", 5, 3)], AS_OF)).toThrow(/Duplicate/);
    expect(() => planStalenessEscalations([pr("", 5, 3)], AS_OF)).toThrow(TypeError);
    expect(() => planStalenessEscalations([pr("a", 3, 5)], AS_OF)).toThrow(/before createdAt/);
    expect(() => planStalenessEscalations([pr("a", 5, -1)], AS_OF)).toThrow(/after asOf/);
    expect(() =>
      planStalenessEscalations([{ id: "a", createdAt: "bogus", lastActivityAt: AS_OF }], AS_OF),
    ).toThrow(/createdAt/);
    expect(() => planStalenessEscalations([], AS_OF, { levels: [] })).toThrow(/empty/);
    expect(() =>
      planStalenessEscalations([], AS_OF, {
        levels: [
          { name: "a", idleDays: 5 },
          { name: "b", idleDays: 5 },
        ],
      }),
    ).toThrow(/strictly increasing/);
    expect(() =>
      planStalenessEscalations([], AS_OF, {
        levels: [
          { name: "a", idleDays: 1 },
          { name: "a", idleDays: 2 },
        ],
      }),
    ).toThrow(/Duplicate escalation level/);
    expect(() => planStalenessEscalations([], AS_OF, { levels: [{ name: "a", idleDays: -1 }] })).toThrow(RangeError);
    expect(() => planStalenessEscalations([], AS_OF, { ageBoostDays: Number.NaN })).toThrow(/ageBoostDays/);
  });
});
