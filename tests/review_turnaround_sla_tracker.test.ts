import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLA_MINUTES,
  trackReviewTurnaroundSla,
} from "../src/review_turnaround_sla_tracker.js";
import type {
  ReviewRequest,
  TurnaroundEntry,
  TurnaroundReport,
  TurnaroundSlaOptions,
} from "../src/review_turnaround_sla_tracker.js";

const MINUTE = 60_000;

/** Fixed epoch base: 2026-01-05T09:00:00Z. */
const BASE = Date.UTC(2026, 0, 5, 9, 0, 0);

function at(base: number, minutes: number): number {
  return base + minutes * MINUTE;
}

function review(
  id: string,
  team: string,
  requestedAt: number,
  completedAt: number | null | undefined,
): ReviewRequest {
  return { id, team, requestedAt, completedAt };
}

function entryOf(report: TurnaroundReport, reviewId: string): TurnaroundEntry {
  const found = report.entries.find((entry) => entry.reviewId === reviewId);
  if (found === undefined) throw new Error(`missing entry ${reviewId}`);
  return found;
}

describe("trackReviewTurnaroundSla: single completed review", () => {
  it("reports elapsed minutes, the applied threshold and the breached flag", () => {
    const report = trackReviewTurnaroundSla(
      [review("rev-1", "core", at(BASE, 0), at(BASE, 90))],
      { now: at(BASE, 120), slaMinutesByTeam: { core: 60 } },
    );
    expect(report.entries).toEqual([
      {
        reviewId: "rev-1",
        team: "core",
        requestedAt: at(BASE, 0),
        completedAt: at(BASE, 90),
        pending: false,
        elapsedMinutes: 90,
        slaMinutes: 60,
        breached: true,
      },
    ]);
  });

  it("does not breach when the review finishes inside the threshold", () => {
    const report = trackReviewTurnaroundSla(
      [review("rev-1", "core", at(BASE, 0), at(BASE, 30))],
      { slaMinutesByTeam: { core: 60 } },
    );
    expect(report.entries[0]).toMatchObject({
      elapsedMinutes: 30,
      slaMinutes: 60,
      breached: false,
    });
  });

  it("does not breach when elapsed minutes equal the threshold exactly", () => {
    const report = trackReviewTurnaroundSla(
      [review("rev-1", "core", at(BASE, 0), at(BASE, 60))],
      { slaMinutesByTeam: { core: 60 } },
    );
    expect(report.entries[0].elapsedMinutes).toBe(60);
    expect(report.entries[0].breached).toBe(false);
  });

  it("breaches when elapsed minutes exceed the threshold by a fraction", () => {
    const report = trackReviewTurnaroundSla(
      [review("rev-1", "core", at(BASE, 0), at(BASE, 60.5))],
      { slaMinutesByTeam: { core: 60 } },
    );
    expect(report.entries[0].elapsedMinutes).toBeCloseTo(60.5, 10);
    expect(report.entries[0].breached).toBe(true);
  });

  it("supports fractional elapsed minutes and thresholds", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("under", "core", at(BASE, 0), at(BASE, 0) + 30_000), // 0.5 min
        review("exact", "core", at(BASE, 0), at(BASE, 0) + 45_000), // 0.75 min
        review("over", "core", at(BASE, 0), at(BASE, 0) + 60_000), // 1 min
      ],
      { slaMinutesByTeam: { core: 0.75 } },
    );
    expect(entryOf(report, "under").elapsedMinutes).toBe(0.5);
    expect(entryOf(report, "under").breached).toBe(false);
    expect(entryOf(report, "exact").elapsedMinutes).toBe(0.75);
    expect(entryOf(report, "exact").breached).toBe(false);
    expect(entryOf(report, "over").elapsedMinutes).toBe(1);
    expect(entryOf(report, "over").breached).toBe(true);
  });

  it("reports zero elapsed minutes for a review completed at its request time", () => {
    const report = trackReviewTurnaroundSla(
      [review("instant", "core", at(BASE, 10), at(BASE, 10))],
      { slaMinutesByTeam: { core: 0 } },
    );
    expect(report.entries[0]).toMatchObject({ elapsedMinutes: 0, breached: false, pending: false });
  });

  it("clamps elapsed minutes to zero when completion predates the request", () => {
    const report = trackReviewTurnaroundSla(
      [review("clock-skew", "core", at(BASE, 100), at(BASE, 40))],
      { slaMinutesByTeam: { core: 10 } },
    );
    expect(report.entries[0]).toMatchObject({
      elapsedMinutes: 0,
      breached: false,
      pending: false,
      requestedAt: at(BASE, 100),
      completedAt: at(BASE, 40),
    });
  });

  it("treats a zero-minute threshold as breaching any positive elapsed time", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("zero-wait", "core", at(BASE, 0), at(BASE, 0)),
        review("one-second", "core", at(BASE, 0), at(BASE, 0) + 1_000),
      ],
      { slaMinutesByTeam: { core: 0 } },
    );
    expect(entryOf(report, "zero-wait").breached).toBe(false);
    expect(entryOf(report, "one-second").elapsedMinutes).toBeCloseTo(1 / 60, 10);
    expect(entryOf(report, "one-second").breached).toBe(true);
  });

  it("accepts pre-epoch (negative) timestamps", () => {
    const report = trackReviewTurnaroundSla(
      [review("old", "core", -90 * MINUTE, -30 * MINUTE)],
      { now: 0, slaMinutesByTeam: { core: 30 } },
    );
    expect(report.entries[0].elapsedMinutes).toBe(60);
    expect(report.entries[0].breached).toBe(true);
  });
});

describe("trackReviewTurnaroundSla: pending reviews", () => {
  it("measures a pending review against options.now", () => {
    const report = trackReviewTurnaroundSla(
      [review("waiting", "core", at(BASE, 0), null)],
      { now: at(BASE, 45), slaMinutesByTeam: { core: 60 } },
    );
    expect(report.entries[0]).toEqual({
      reviewId: "waiting",
      team: "core",
      requestedAt: at(BASE, 0),
      completedAt: null,
      pending: true,
      elapsedMinutes: 45,
      slaMinutes: 60,
      breached: false,
    });
  });

  it("treats an omitted completedAt as pending", () => {
    const report = trackReviewTurnaroundSla(
      [{ id: "open", team: "core", requestedAt: at(BASE, 0) }],
      { now: at(BASE, 30), slaMinutesByTeam: { core: 25 } },
    );
    expect(report.entries[0]).toMatchObject({
      completedAt: null,
      pending: true,
      elapsedMinutes: 30,
      breached: true,
    });
  });

  it("flags a pending review once the clock passes the threshold", () => {
    const pending = [review("waiting", "core", at(BASE, 0), null)];
    const options: TurnaroundSlaOptions = { slaMinutesByTeam: { core: 60 } };
    const inside = trackReviewTurnaroundSla(pending, { ...options, now: at(BASE, 60) });
    const beyond = trackReviewTurnaroundSla(pending, { ...options, now: at(BASE, 61) });
    expect(inside.entries[0]).toMatchObject({ elapsedMinutes: 60, breached: false });
    expect(beyond.entries[0]).toMatchObject({ elapsedMinutes: 61, breached: true });
  });

  it("clamps a pending review requested after the reference clock to zero", () => {
    const report = trackReviewTurnaroundSla(
      [review("future", "core", at(BASE, 120), null)],
      { now: at(BASE, 60), slaMinutesByTeam: { core: 10 } },
    );
    expect(report.entries[0]).toMatchObject({ elapsedMinutes: 0, breached: false, pending: true });
  });

  it("defaults now to the latest timestamp in the input when omitted", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("a", "core", at(BASE, 0), at(BASE, 20)),
        review("b", "core", at(BASE, 10), null),
        review("c", "core", at(BASE, 50), null),
      ],
      { slaMinutesByTeam: { core: 60 } },
    );
    // Latest timestamp is 50 minutes (the request of "c").
    expect(entryOf(report, "b").elapsedMinutes).toBe(40);
    expect(entryOf(report, "c").elapsedMinutes).toBe(0);
    expect(entryOf(report, "c").breached).toBe(false);
  });

  it("uses the latest completion timestamp of a completed review as the implicit clock", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("done", "core", at(BASE, 0), at(BASE, 100)),
        review("open", "core", at(BASE, 0), null),
      ],
      { slaMinutesByTeam: { core: 60 } },
    );
    expect(entryOf(report, "open").elapsedMinutes).toBe(100);
    expect(entryOf(report, "open").breached).toBe(true);
  });

  it("measures a pending review at zero when it is the only review and now is omitted", () => {
    const report = trackReviewTurnaroundSla([review("only", "core", at(BASE, 30), null)]);
    expect(report.entries[0]).toMatchObject({ elapsedMinutes: 0, pending: true });
  });
});

describe("trackReviewTurnaroundSla: thresholds by team", () => {
  it("applies each team's configured threshold to its own reviews", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("api-1", "api", at(BASE, 0), at(BASE, 30)),
        review("web-1", "web", at(BASE, 0), at(BASE, 30)),
        review("infra-1", "infra", at(BASE, 0), at(BASE, 30)),
      ],
      { slaMinutesByTeam: { api: 15, web: 30, infra: 45 } },
    );
    expect(entryOf(report, "api-1")).toMatchObject({ slaMinutes: 15, breached: true });
    expect(entryOf(report, "web-1")).toMatchObject({ slaMinutes: 30, breached: false });
    expect(entryOf(report, "infra-1")).toMatchObject({ slaMinutes: 45, breached: false });
  });

  it("falls back to defaultSlaMinutes for teams without an entry", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("known", "api", at(BASE, 0), at(BASE, 50)),
        review("unknown", "design", at(BASE, 0), at(BASE, 50)),
      ],
      { slaMinutesByTeam: { api: 30 }, defaultSlaMinutes: 40 },
    );
    expect(entryOf(report, "known")).toMatchObject({ slaMinutes: 30, breached: true });
    expect(entryOf(report, "unknown")).toMatchObject({ slaMinutes: 40, breached: true });
  });

  it("uses 60 minutes as the default threshold and DEFAULT_SLA_MINUTES constant", () => {
    expect(DEFAULT_SLA_MINUTES).toBe(60);
    const report = trackReviewTurnaroundSla([
      review("hit-default", "anything", at(BASE, 0), at(BASE, 60)),
      review("over-default", "anything", at(BASE, 0), at(BASE, 61)),
    ]);
    expect(entryOf(report, "hit-default")).toMatchObject({ slaMinutes: 60, breached: false });
    expect(entryOf(report, "over-default")).toMatchObject({ slaMinutes: 60, breached: true });
  });

  it("supports an explicit defaultSlaMinutes without any team map", () => {
    const report = trackReviewTurnaroundSla(
      [review("r", "web", at(BASE, 0), at(BASE, 20))],
      { defaultSlaMinutes: 10 },
    );
    expect(report.entries[0]).toMatchObject({ slaMinutes: 10, breached: true });
  });

  it("marks reviews of a team mapped to null as untracked", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("untracked", "research", at(BASE, 0), at(BASE, 500)),
        review("tracked", "api", at(BASE, 0), at(BASE, 5)),
      ],
      { slaMinutesByTeam: { research: null, api: 30 } },
    );
    expect(entryOf(report, "untracked")).toMatchObject({
      elapsedMinutes: 500,
      slaMinutes: null,
      breached: null,
    });
    expect(entryOf(report, "tracked")).toMatchObject({ slaMinutes: 30, breached: false });
  });

  it("ignores undefined values in the team map and uses the default", () => {
    const report = trackReviewTurnaroundSla(
      [review("r", "api", at(BASE, 0), at(BASE, 61))],
      { slaMinutesByTeam: { api: undefined }, defaultSlaMinutes: 60 },
    );
    expect(report.entries[0]).toMatchObject({ slaMinutes: 60, breached: true });
  });

  it("treats teams named like Object.prototype members as ordinary keys", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("constructor", "constructor", at(BASE, 0), at(BASE, 90)),
        review("toString", "toString", at(BASE, 0), at(BASE, 90)),
        review("proto", "__proto__", at(BASE, 0), at(BASE, 90)),
      ],
      { defaultSlaMinutes: 60 },
    );
    for (const id of ["constructor", "toString", "proto"]) {
      expect(entryOf(report, id)).toMatchObject({ slaMinutes: 60, breached: true });
    }
  });

  it("applies an explicit threshold to a team named like an Object.prototype member", () => {
    const byTeam: Record<string, number> = {};
    Object.defineProperty(byTeam, "constructor", {
      value: 5,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const report = trackReviewTurnaroundSla(
      [review("r", "constructor", at(BASE, 0), at(BASE, 10))],
      { slaMinutesByTeam: byTeam },
    );
    expect(report.entries[0]).toMatchObject({ slaMinutes: 5, breached: true });
  });

  it("is not confused by inherited properties on the team map", () => {
    const inherited = Object.create({ api: 1 }) as Record<string, number>;
    inherited.web = 90;
    const report = trackReviewTurnaroundSla(
      [
        review("api", "api", at(BASE, 0), at(BASE, 30)),
        review("web", "web", at(BASE, 0), at(BASE, 30)),
      ],
      { slaMinutesByTeam: inherited, defaultSlaMinutes: 45 },
    );
    // Inherited "api" is ignored, so the default applies; own "web" is honoured.
    expect(entryOf(report, "api")).toMatchObject({ slaMinutes: 45, breached: false });
    expect(entryOf(report, "web")).toMatchObject({ slaMinutes: 90, breached: false });
  });

  it("keeps team names case-sensitive", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("lower", "api", at(BASE, 0), at(BASE, 20)),
        review("upper", "API", at(BASE, 0), at(BASE, 20)),
      ],
      { slaMinutesByTeam: { api: 10 }, defaultSlaMinutes: 60 },
    );
    expect(entryOf(report, "lower")).toMatchObject({ slaMinutes: 10, breached: true });
    expect(entryOf(report, "upper")).toMatchObject({ slaMinutes: 60, breached: false });
  });
});

describe("trackReviewTurnaroundSla: ordering and determinism", () => {
  const reviews: ReviewRequest[] = [
    review("rev-10", "web", at(BASE, 0), at(BASE, 40)),
    review("rev-2", "api", at(BASE, 0), at(BASE, 10)),
    review("rev-1", "api", at(BASE, 0), at(BASE, 50)),
    review("Rev-3", "web", at(BASE, 0), at(BASE, 20)),
  ];
  const options: TurnaroundSlaOptions = {
    now: at(BASE, 120),
    slaMinutesByTeam: { api: 30, web: 25 },
  };

  it("sorts entries by review id using code unit order", () => {
    const report = trackReviewTurnaroundSla(reviews, options);
    // "Rev-3" (uppercase R = 0x52) sorts before "rev-*" (0x72), and "rev-1" < "rev-10" < "rev-2".
    expect(report.entries.map((entry) => entry.reviewId)).toEqual([
      "Rev-3",
      "rev-1",
      "rev-10",
      "rev-2",
    ]);
  });

  it("produces the same result for every input order", () => {
    const expected = trackReviewTurnaroundSla(reviews, options);
    expect(trackReviewTurnaroundSla([...reviews].reverse(), options)).toEqual(expected);
    expect(
      trackReviewTurnaroundSla([reviews[2], reviews[0], reviews[3], reviews[1]], options),
    ).toEqual(expected);
  });

  it("is deterministic across repeated calls", () => {
    const first = trackReviewTurnaroundSla(reviews, options);
    const second = trackReviewTurnaroundSla(reviews, options);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("does not mutate its reviews or the team map", () => {
    const input = reviews.map((item) => ({ ...item }));
    const byTeam = { api: 30, web: 25 };
    const snapshot = structuredClone(input);
    const optionsSnapshot = structuredClone(options);
    trackReviewTurnaroundSla(input, { ...options, slaMinutesByTeam: byTeam });
    expect(input).toEqual(snapshot);
    expect(byTeam).toEqual({ api: 30, web: 25 });
    expect(options).toEqual(optionsSnapshot);
  });

  it("accepts an empty review list", () => {
    const report = trackReviewTurnaroundSla([]);
    expect(report).toEqual({
      entries: [],
      summary: {
        totalReviews: 0,
        trackedReviews: 0,
        breachedReviews: 0,
        pendingReviews: 0,
        breachRate: 0,
        avgElapsedMinutes: null,
        maxElapsedMinutes: null,
        teams: [],
      },
    });
  });
});

describe("trackReviewTurnaroundSla: aggregate summary", () => {
  const mixedReviews: ReviewRequest[] = [
    review("api-1", "api", at(BASE, 0), at(BASE, 10)), // 10 min, sla 30 -> ok
    review("api-2", "api", at(BASE, 0), at(BASE, 50)), // 50 min, sla 30 -> breach
    review("api-3", "api", at(BASE, 0), null), // pending: 120 min at now, sla 30 -> breach
    review("web-1", "web", at(BASE, 0), at(BASE, 20)), // 20 min, sla 20 -> ok (equal)
    review("web-2", "web", at(BASE, 0), at(BASE, 60)), // 60 min, sla 20 -> breach
    review("design-1", "design", at(BASE, 0), at(BASE, 80)), // untracked -> excluded
    review("design-2", "design", at(BASE, 0), null), // untracked, pending
  ];
  const mixedOptions: TurnaroundSlaOptions = {
    now: at(BASE, 120),
    slaMinutesByTeam: { api: 30, web: 20, design: null },
  };

  it("aggregates counts, breach rate and elapsed statistics across teams", () => {
    const { summary } = trackReviewTurnaroundSla(mixedReviews, mixedOptions);
    expect(summary).toMatchObject({
      totalReviews: 7,
      trackedReviews: 5,
      breachedReviews: 3,
      pendingReviews: 2,
      breachRate: 3 / 5,
    });
    // Elapsed: 10, 50, 120, 20, 60, 80, 120 -> sum 460 over 7 reviews.
    expect(summary.avgElapsedMinutes).toBeCloseTo(460 / 7, 10);
    expect(summary.maxElapsedMinutes).toBe(120);
  });

  it("breaks the summary down by team, sorted by team name", () => {
    const { summary } = trackReviewTurnaroundSla(mixedReviews, mixedOptions);
    expect(summary.teams.map((team) => team.team)).toEqual(["api", "design", "web"]);
    expect(summary.teams).toEqual([
      {
        team: "api",
        trackedCount: 3,
        breachedCount: 2,
        pendingCount: 1,
        thresholdMinutes: 30,
        avgElapsedMinutes: 60, // (10 + 50 + 120) / 3
        maxElapsedMinutes: 120,
        breachRate: 2 / 3,
      },
      {
        team: "design",
        trackedCount: 0,
        breachedCount: 0,
        pendingCount: 1,
        thresholdMinutes: null,
        avgElapsedMinutes: 100, // (80 + 120) / 2
        maxElapsedMinutes: 120,
        breachRate: 0,
      },
      {
        team: "web",
        trackedCount: 2,
        breachedCount: 1,
        pendingCount: 0,
        thresholdMinutes: 20,
        avgElapsedMinutes: 40, // (20 + 60) / 2
        maxElapsedMinutes: 60,
        breachRate: 0.5,
      },
    ]);
  });

  it("excludes untracked teams from tracked and breached counts but not from elapsed statistics", () => {
    const { summary } = trackReviewTurnaroundSla(
      [review("u", "design", at(BASE, 0), at(BASE, 300)), review("t", "api", at(BASE, 0), at(BASE, 5))],
      { slaMinutesByTeam: { api: 30, design: null } },
    );
    expect(summary).toMatchObject({
      totalReviews: 2,
      trackedReviews: 1,
      breachedReviews: 0,
      breachRate: 0,
      maxElapsedMinutes: 300,
    });
    expect(summary.avgElapsedMinutes).toBe(152.5);
  });

  it("reports a zero breach rate when nothing is tracked", () => {
    const { summary } = trackReviewTurnaroundSla(
      [review("u1", "design", at(BASE, 0), at(BASE, 500))],
      { slaMinutesByTeam: { design: null } },
    );
    expect(summary).toMatchObject({ totalReviews: 1, trackedReviews: 0, breachedReviews: 0, breachRate: 0 });
    expect(summary.teams).toEqual([
      {
        team: "design",
        trackedCount: 0,
        breachedCount: 0,
        pendingCount: 0,
        thresholdMinutes: null,
        avgElapsedMinutes: 500,
        maxElapsedMinutes: 500,
        breachRate: 0,
      },
    ]);
  });

  it("counts a fully breached team with a breach rate of 1", () => {
    const { summary } = trackReviewTurnaroundSla(
      [
        review("a", "api", at(BASE, 0), at(BASE, 31)),
        review("b", "api", at(BASE, 0), at(BASE, 40)),
      ],
      { slaMinutesByTeam: { api: 30 } },
    );
    expect(summary.breachRate).toBe(1);
    expect(summary.teams[0].breachRate).toBe(1);
    expect(summary.teams[0].breachedCount).toBe(2);
    expect(summary.teams[0].thresholdMinutes).toBe(30);
  });

  it("keeps a team summary consistent with its entries", () => {
    const report = trackReviewTurnaroundSla(mixedReviews, mixedOptions);
    for (const team of report.summary.teams) {
      const own = report.entries.filter((entry) => entry.team === team.team);
      expect(team.trackedCount).toBe(own.filter((entry) => entry.slaMinutes !== null).length);
      expect(team.breachedCount).toBe(own.filter((entry) => entry.breached === true).length);
      expect(team.pendingCount).toBe(own.filter((entry) => entry.pending).length);
      const elapsed = own.map((entry) => entry.elapsedMinutes);
      expect(team.maxElapsedMinutes).toBe(Math.max(...elapsed));
      expect(team.avgElapsedMinutes).toBeCloseTo(
        elapsed.reduce((sum, value) => sum + value, 0) / elapsed.length,
        10,
      );
    }
  });

  it("groups several reviews of the same team with different thresholds untouched", () => {
    const report = trackReviewTurnaroundSla(
      [
        review("r1", "api", at(BASE, 0), at(BASE, 45)),
        review("r2", "api", at(BASE, 0), at(BASE, 45)),
      ],
      { slaMinutesByTeam: { api: 45 } },
    );
    expect(report.summary.teams).toHaveLength(1);
    expect(report.summary.teams[0]).toMatchObject({
      trackedCount: 2,
      breachedCount: 0,
      thresholdMinutes: 45,
      breachRate: 0,
    });
  });

  it("does not read the wall clock: the same input gives the same output whenever it runs", () => {
    const a = trackReviewTurnaroundSla(mixedReviews, mixedOptions);
    const b = trackReviewTurnaroundSla(mixedReviews, mixedOptions);
    expect(b).toEqual(a);
    // An omitted `now` is derived from the input, never from Date.now().
    const implicitA = trackReviewTurnaroundSla([review("x", "api", -10 * MINUTE, null)], {});
    const implicitB = trackReviewTurnaroundSla([review("x", "api", -10 * MINUTE, null)], {});
    expect(implicitA.entries[0].elapsedMinutes).toBe(0);
    expect(implicitB).toEqual(implicitA);
  });
});

describe("trackReviewTurnaroundSla: validation", () => {
  const valid = review("ok", "api", at(BASE, 0), at(BASE, 10));

  it("rejects invalid review identifiers", () => {
    expect(() => trackReviewTurnaroundSla([{ ...valid, id: "" }])).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla([{ ...valid, id: 42 as unknown as string }]),
    ).toThrow(TypeError);
  });

  it("rejects invalid teams", () => {
    expect(() => trackReviewTurnaroundSla([{ ...valid, team: "" }])).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla([{ ...valid, team: undefined as unknown as string }]),
    ).toThrow(TypeError);
  });

  it("rejects non-finite timestamps", () => {
    expect(() => trackReviewTurnaroundSla([{ ...valid, requestedAt: Number.NaN }])).toThrow(RangeError);
    expect(() => trackReviewTurnaroundSla([{ ...valid, requestedAt: Number.POSITIVE_INFINITY }])).toThrow(
      RangeError,
    );
    expect(() => trackReviewTurnaroundSla([{ ...valid, completedAt: Number.NaN }])).toThrow(RangeError);
    expect(() =>
      trackReviewTurnaroundSla([{ ...valid, completedAt: Number.NEGATIVE_INFINITY }]),
    ).toThrow(RangeError);
  });

  it("rejects a review that is not an object with the required fields", () => {
    expect(() =>
      trackReviewTurnaroundSla([null as unknown as ReviewRequest]),
    ).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla([{ ...valid, requestedAt: "0" as unknown as number }]),
    ).toThrow(RangeError);
  });

  it("rejects duplicate review ids", () => {
    expect(() => trackReviewTurnaroundSla([valid, { ...valid, completedAt: at(BASE, 20) }])).toThrow(
      /Duplicate review id/,
    );
    expect(() =>
      trackReviewTurnaroundSla([
        review("dup", "api", at(BASE, 0), at(BASE, 1)),
        review("other", "web", at(BASE, 0), at(BASE, 1)),
        review("dup", "web", at(BASE, 0), null),
      ]),
    ).toThrow(/Duplicate review id/);
  });

  it("rejects invalid threshold options", () => {
    expect(() => trackReviewTurnaroundSla([valid], { defaultSlaMinutes: -1 })).toThrow(RangeError);
    expect(() => trackReviewTurnaroundSla([valid], { defaultSlaMinutes: Number.NaN })).toThrow(RangeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], { slaMinutesByTeam: { api: -5 } }),
    ).toThrow(RangeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], { slaMinutesByTeam: { api: Number.POSITIVE_INFINITY } }),
    ).toThrow(RangeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], {
        slaMinutesByTeam: { api: "30" as unknown as number },
      }),
    ).toThrow(RangeError);
  });

  it("rejects invalid reference clocks", () => {
    expect(() => trackReviewTurnaroundSla([valid], { now: Number.NaN })).toThrow(RangeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], { now: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
  });

  it("rejects a malformed team threshold table", () => {
    expect(() =>
      trackReviewTurnaroundSla([valid], { slaMinutesByTeam: null as unknown as Record<string, number> }),
    ).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], { slaMinutesByTeam: [] as unknown as Record<string, number> }),
    ).toThrow(TypeError);
  });

  it("rejects an invalid review list", () => {
    expect(() =>
      trackReviewTurnaroundSla(null as unknown as ReviewRequest[]),
    ).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla(undefined as unknown as ReviewRequest[]),
    ).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla({ length: 0 } as unknown as ReviewRequest[]),
    ).toThrow(TypeError);
  });

  it("rejects a null or non-object options argument", () => {
    expect(() =>
      trackReviewTurnaroundSla([valid], null as unknown as TurnaroundSlaOptions),
    ).toThrow(TypeError);
    expect(() =>
      trackReviewTurnaroundSla([valid], "fast" as unknown as TurnaroundSlaOptions),
    ).toThrow(TypeError);
  });

  it("does not report a breach for a team mapped to null even with a huge elapsed time", () => {
    const report = trackReviewTurnaroundSla(
      [review("u", "design", 0, 10_000_000 * MINUTE)],
      { slaMinutesByTeam: { design: null }, defaultSlaMinutes: 1 },
    );
    expect(report.entries[0].breached).toBeNull();
    expect(report.summary.breachedReviews).toBe(0);
    expect(report.summary.trackedReviews).toBe(0);
  });
});

describe("trackReviewTurnaroundSla: invariance checks (iteration order == source order)", () => {
  const teamNames = ["api", "web", "infra", "design"];
  const reviews: ReviewRequest[] = [
    review("b", "web", at(BASE, 0), at(BASE, 15)),
    review("a", "api", at(BASE, 0), at(BASE, 45)),
    review("c", "infra", at(BASE, 0), null),
    review("d", "design", at(BASE, 0), at(BASE, 10)),
    review("e", "api", at(BASE, 0), at(BASE, 30)),
  ];
  const options: TurnaroundSlaOptions = {
    now: at(BASE, 90),
    slaMinutesByTeam: { api: 30, web: 30, infra: 15, design: null },
  };

  it("returns ids sorted and stable across shuffles", () => {
    const expected = trackReviewTurnaroundSla(reviews, options);
    const shuffled = [reviews[3], reviews[1], reviews[4], reviews[0], reviews[2]];
    expect(trackReviewTurnaroundSla(shuffled, options)).toEqual(expected);
    expect(expected.entries.map((entry) => entry.reviewId)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("returns teams sorted and independent of review input order", () => {
    const expected = trackReviewTurnaroundSla(reviews, options);
    const shuffled = [reviews[4], reviews[2], reviews[3], reviews[1], reviews[0]];
    const other = trackReviewTurnaroundSla(shuffled, options);
    expect(other.summary.teams.map((team) => team.team)).toEqual(["api", "design", "infra", "web"]);
    expect(other.summary).toEqual(expected.summary);
  });

  it("registers every team in the summary even if the map lists extra teams", () => {
    const report = trackReviewTurnaroundSla(reviews, options);
    for (const name of teamNames) {
      expect(report.summary.teams.some((team) => team.team === name)).toBe(true);
    }
    const unused = trackReviewTurnaroundSla(
      [review("only", "api", at(BASE, 0), at(BASE, 1))],
      { slaMinutesByTeam: { api: 5, unused: 99 } },
    );
    expect(unused.summary.teams.map((team) => team.team)).toEqual(["api"]);
  });
});
