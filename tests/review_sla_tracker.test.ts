import { describe, expect, it } from "vitest";
import {
  businessMsBetween,
  computeReviewSla,
  summarizeTeamSla,
} from "../src/review_sla_tracker.js";
import type {
  BusinessHours,
  PullRequestReviewTimeline,
  ReviewEventKind,
  ReviewSlaOptions,
} from "../src/review_sla_tracker.js";

const HOUR = 3_600_000;

/** UTC timestamp in January 2026; the 5th is a Monday, the 10th a Saturday. */
function at(day: number, hour: number, minute = 0): number {
  return Date.UTC(2026, 0, day, hour, minute);
}

function pr(
  prId: string,
  events: ReadonlyArray<[ReviewEventKind, number, string?]>,
  author = "alice",
): PullRequestReviewTimeline {
  return {
    prId,
    author,
    events: events.map(([kind, time, actor]) => ({ kind, at: time, actor })),
  };
}

const OPTIONS: ReviewSlaOptions = { now: at(16, 12), firstResponseSlaMs: 4 * HOUR };

describe("businessMsBetween", () => {
  it("counts only time inside the default Monday-Friday 09:00-17:00 UTC window", () => {
    expect(businessMsBetween(at(5, 10), at(5, 12))).toBe(2 * HOUR);
    expect(businessMsBetween(at(5, 7), at(5, 20))).toBe(8 * HOUR);
    expect(businessMsBetween(at(5, 16), at(6, 10))).toBe(2 * HOUR);
  });

  it("skips weekends", () => {
    expect(businessMsBetween(at(9, 16), at(12, 10))).toBe(2 * HOUR);
    expect(businessMsBetween(at(10, 0), at(12, 0))).toBe(0);
  });

  it("returns 0 for empty or reversed intervals", () => {
    expect(businessMsBetween(at(5, 10), at(5, 10))).toBe(0);
    expect(businessMsBetween(at(5, 12), at(5, 10))).toBe(0);
  });

  it("honours custom days, hours and UTC offsets", () => {
    const weekendShift: BusinessHours = { days: [0, 6], startHour: 10, endHour: 14 };
    expect(businessMsBetween(at(9, 0), at(12, 0), weekendShift)).toBe(8 * HOUR);

    // 09:00-17:00 at UTC+2 is 07:00-15:00 UTC.
    const plusTwo: BusinessHours = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, utcOffsetMinutes: 120 };
    expect(businessMsBetween(at(5, 6), at(5, 8), plusTwo)).toBe(1 * HOUR);
    expect(businessMsBetween(at(5, 14), at(5, 16), plusTwo)).toBe(1 * HOUR);
  });

  it("uses the local weekday when the offset crosses midnight", () => {
    // Saturday 2026-01-10 at 23:00 UTC is Sunday 08:00 at UTC+9.
    const sundayOnly: BusinessHours = { days: [0], startHour: 8, endHour: 9, utcOffsetMinutes: 540 };
    expect(businessMsBetween(at(10, 23), at(11, 1), sundayOnly)).toBe(1 * HOUR);
  });

  it("supports a full-day window", () => {
    const allDay: BusinessHours = { days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 };
    expect(businessMsBetween(at(9, 12), at(12, 12), allDay)).toBe(72 * HOUR);
  });

  it("rejects invalid business hours", () => {
    expect(() => businessMsBetween(0, 1, { days: [], startHour: 9, endHour: 17 })).toThrow(RangeError);
    expect(() => businessMsBetween(0, 1, { days: [7], startHour: 9, endHour: 17 })).toThrow(RangeError);
    expect(() => businessMsBetween(0, 1, { days: [1], startHour: 17, endHour: 9 })).toThrow(RangeError);
    expect(() => businessMsBetween(0, 1, { days: [1], startHour: 9, endHour: 25 })).toThrow(RangeError);
    expect(() =>
      businessMsBetween(0, 1, { days: [1], startHour: 9, endHour: 17, utcOffsetMinutes: 24 * 60 }),
    ).toThrow(RangeError);
  });
});

describe("computeReviewSla", () => {
  it("measures a first response within the SLA", () => {
    const report = computeReviewSla(
      pr("1", [
        ["review_requested", at(5, 9)],
        ["reviewed", at(5, 11), "bob"],
      ]),
      OPTIONS,
    );
    expect(report).toEqual({
      prId: "1",
      requestedAt: at(5, 9),
      firstResponseAt: at(5, 11),
      waitMs: 2 * HOUR,
      awaitingFirstResponse: false,
      firstResponseBreached: false,
      revisionRounds: [],
    });
  });

  it("flags a breach measured in business hours across a weekend", () => {
    const report = computeReviewSla(
      pr("2", [
        ["review_requested", at(9, 15)],
        ["reviewed", at(12, 12), "bob"],
      ]),
      OPTIONS,
    );
    expect(report.waitMs).toBe(5 * HOUR);
    expect(report.firstResponseBreached).toBe(true);
  });

  it("does not breach when the wait equals the SLA exactly", () => {
    const report = computeReviewSla(
      pr("3", [
        ["review_requested", at(5, 9)],
        ["reviewed", at(5, 13), "bob"],
      ]),
      OPTIONS,
    );
    expect(report.waitMs).toBe(4 * HOUR);
    expect(report.firstResponseBreached).toBe(false);
  });

  it("does not count weekend-only waits against the SLA", () => {
    const report = computeReviewSla(
      pr("4", [
        ["review_requested", at(10, 9)],
        ["reviewed", at(11, 20), "bob"],
      ]),
      OPTIONS,
    );
    expect(report.waitMs).toBe(0);
    expect(report.firstResponseBreached).toBe(false);
  });

  it("measures pending reviews against the reference clock", () => {
    const timeline = pr("5", [["review_requested", at(16, 9)]]);
    const early = computeReviewSla(timeline, { ...OPTIONS, now: at(16, 12) });
    expect(early).toMatchObject({
      firstResponseAt: null,
      waitMs: 3 * HOUR,
      awaitingFirstResponse: true,
      firstResponseBreached: false,
    });
    const late = computeReviewSla(timeline, { ...OPTIONS, now: at(16, 14) });
    expect(late.waitMs).toBe(5 * HOUR);
    expect(late.firstResponseBreached).toBe(true);
  });

  it("ignores self-reviews and reviews before the request", () => {
    const report = computeReviewSla(
      pr("6", [
        ["reviewed", at(5, 9), "carol"],
        ["review_requested", at(5, 10)],
        ["reviewed", at(5, 11), "alice"],
        ["reviewed", at(5, 12), "bob"],
      ]),
      OPTIONS,
    );
    expect(report.firstResponseAt).toBe(at(5, 12));
    expect(report.waitMs).toBe(2 * HOUR);
  });

  it("starts the SLA clock at the first of several review requests", () => {
    const report = computeReviewSla(
      pr("7", [
        ["review_requested", at(5, 9)],
        ["review_requested", at(5, 12)],
        ["reviewed", at(5, 13), "bob"],
      ]),
      OPTIONS,
    );
    expect(report.requestedAt).toBe(at(5, 9));
    expect(report.waitMs).toBe(4 * HOUR);
  });

  it("returns an untracked report when review was never requested", () => {
    const report = computeReviewSla(pr("8", [["reviewed", at(5, 9), "bob"]]), OPTIONS);
    expect(report).toEqual({
      prId: "8",
      requestedAt: null,
      firstResponseAt: null,
      waitMs: null,
      awaitingFirstResponse: false,
      firstResponseBreached: false,
      revisionRounds: [],
    });
  });

  it("tracks revision rounds and their latency", () => {
    const report = computeReviewSla(
      pr("9", [
        ["review_requested", at(5, 9)],
        ["reviewed", at(5, 10), "bob"],
        ["revised", at(5, 11), "alice"],
        ["revised", at(5, 12), "alice"],
        ["reviewed", at(5, 14), "bob"],
        ["revised", at(5, 16), "alice"],
        ["reviewed", at(6, 10), "carol"],
      ]),
      OPTIONS,
    );
    expect(report.revisionRounds).toEqual([
      { revisedAt: at(5, 11), respondedAt: at(5, 14), latencyMs: 3 * HOUR },
      { revisedAt: at(5, 16), respondedAt: at(6, 10), latencyMs: 2 * HOUR },
    ]);
  });

  it("keeps an unanswered revision open until the reference clock", () => {
    const report = computeReviewSla(
      pr("10", [
        ["review_requested", at(15, 9)],
        ["reviewed", at(15, 10), "bob"],
        ["revised", at(15, 15), "alice"],
        ["reviewed", at(15, 16), "alice"],
      ]),
      OPTIONS,
    );
    expect(report.revisionRounds).toEqual([
      { revisedAt: at(15, 15), respondedAt: null, latencyMs: 5 * HOUR },
    ]);
  });

  it("ignores revisions before the first response and reviews without a revision", () => {
    const report = computeReviewSla(
      pr("11", [
        ["review_requested", at(5, 9)],
        ["revised", at(5, 10), "alice"],
        ["reviewed", at(5, 11), "bob"],
        ["reviewed", at(5, 12), "carol"],
      ]),
      OPTIONS,
    );
    expect(report.revisionRounds).toEqual([]);
  });

  it("orders events by time and keeps input order on ties", () => {
    const report = computeReviewSla(
      pr("12", [
        ["reviewed", at(5, 11), "bob"],
        ["review_requested", at(5, 9)],
        ["revised", at(5, 12), "alice"],
        ["reviewed", at(5, 12), "carol"],
      ]),
      OPTIONS,
    );
    expect(report.firstResponseAt).toBe(at(5, 11));
    expect(report.revisionRounds).toEqual([
      { revisedAt: at(5, 12), respondedAt: at(5, 12), latencyMs: 0 },
    ]);
  });

  it("does not mutate its input", () => {
    const timeline = pr("13", [
      ["reviewed", at(5, 11), "bob"],
      ["review_requested", at(5, 9)],
    ]);
    const snapshot = structuredClone(timeline);
    computeReviewSla(timeline, OPTIONS);
    expect(timeline).toEqual(snapshot);
  });

  it("rejects invalid timelines and options", () => {
    const valid = pr("14", [["review_requested", at(5, 9)]]);
    expect(() => computeReviewSla({ ...valid, prId: "" }, OPTIONS)).toThrow(TypeError);
    expect(() =>
      computeReviewSla(pr("14", [["merged" as ReviewEventKind, at(5, 9)]]), OPTIONS),
    ).toThrow(TypeError);
    expect(() => computeReviewSla(pr("14", [["review_requested", Number.NaN]]), OPTIONS)).toThrow(
      RangeError,
    );
    expect(() => computeReviewSla(pr("14", [["review_requested", at(17, 9)]]), OPTIONS)).toThrow(
      /after the reference clock/,
    );
    expect(() => computeReviewSla(valid, { ...OPTIONS, now: Number.NaN })).toThrow(RangeError);
    expect(() => computeReviewSla(valid, { ...OPTIONS, firstResponseSlaMs: -1 })).toThrow(RangeError);
    expect(() =>
      computeReviewSla(valid, { ...OPTIONS, businessHours: { days: [1], startHour: 9, endHour: 9 } }),
    ).toThrow(RangeError);
  });
});

describe("summarizeTeamSla", () => {
  it("aggregates waits, breaches and revision latency across PRs", () => {
    const summary = summarizeTeamSla(
      [
        pr("b", [
          ["review_requested", at(5, 9)],
          ["reviewed", at(5, 15), "bob"],
          ["revised", at(5, 16), "alice"],
          ["reviewed", at(6, 11), "bob"],
        ]),
        pr("a", [
          ["review_requested", at(5, 9)],
          ["reviewed", at(5, 10), "bob"],
          ["revised", at(5, 11), "alice"],
          ["reviewed", at(5, 12), "carol"],
          ["revised", at(16, 10), "alice"],
        ]),
        pr("c", [["review_requested", at(16, 9)]]),
        pr("d", [["revised", at(5, 9), "alice"]]),
      ],
      OPTIONS,
    );

    expect(summary.reports.map((r) => r.prId)).toEqual(["a", "b", "c", "d"]);
    expect(summary).toMatchObject({
      totalPrs: 4,
      trackedPrs: 3,
      respondedPrs: 2,
      awaitingPrs: 1,
      breachedPrs: 1,
      breachRate: 1 / 3,
      wait: { count: 3, minMs: HOUR, maxMs: 6 * HOUR, meanMs: (10 * HOUR) / 3, medianMs: 3 * HOUR, p90Ms: 6 * HOUR },
      revisionRoundCount: 3,
      openRevisionRounds: 1,
      revisionLatency: { count: 2, minMs: HOUR, maxMs: 3 * HOUR, meanMs: 2 * HOUR, medianMs: 2 * HOUR, p90Ms: 3 * HOUR },
    });
  });

  it("returns an empty summary for no PRs", () => {
    expect(summarizeTeamSla([], OPTIONS)).toEqual({
      totalPrs: 0,
      trackedPrs: 0,
      respondedPrs: 0,
      awaitingPrs: 0,
      breachedPrs: 0,
      breachRate: 0,
      wait: null,
      revisionRoundCount: 0,
      openRevisionRounds: 0,
      revisionLatency: null,
      reports: [],
    });
  });

  it("is independent of input order", () => {
    const timelines = [
      pr("x", [["review_requested", at(5, 9)], ["reviewed", at(5, 10), "bob"]]),
      pr("y", [["review_requested", at(6, 9)], ["reviewed", at(6, 15), "bob"]]),
    ];
    expect(summarizeTeamSla([...timelines].reverse(), OPTIONS)).toEqual(
      summarizeTeamSla(timelines, OPTIONS),
    );
  });

  it("rejects duplicate prIds", () => {
    const timeline = pr("dup", [["review_requested", at(5, 9)]]);
    expect(() => summarizeTeamSla([timeline, timeline], OPTIONS)).toThrow(/Duplicate/);
  });
});
