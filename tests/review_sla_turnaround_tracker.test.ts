import { describe, expect, it } from "vitest";
import {
  countReviewSlaStatuses,
  trackReviewSlaTurnaround,
  type ReviewTurnaroundInput,
} from "../src/review_sla_turnaround_tracker.js";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 9, 0, 0);

describe("trackReviewSlaTurnaround", () => {
  it("classifies answered reviews as met, at risk or breached", () => {
    const records = trackReviewSlaTurnaround(
      [
        { id: "met", requestedAt: T0, respondedAt: T0 + 30 * MIN },
        { id: "risk", requestedAt: T0 + 1, respondedAt: T0 + 1 + 50 * MIN },
        { id: "late", requestedAt: T0 + 2, respondedAt: T0 + 2 + 90 * MIN },
      ],
      60,
    );
    expect(records).toEqual([
      {
        id: "met",
        requestedAt: T0,
        respondedAt: T0 + 30 * MIN,
        responded: true,
        turnaroundMinutes: 30,
        slaMinutes: 60,
        status: "met",
      },
      {
        id: "risk",
        requestedAt: T0 + 1,
        respondedAt: T0 + 1 + 50 * MIN,
        responded: true,
        turnaroundMinutes: 50,
        slaMinutes: 60,
        status: "at_risk",
      },
      {
        id: "late",
        requestedAt: T0 + 2,
        respondedAt: T0 + 2 + 90 * MIN,
        responded: true,
        turnaroundMinutes: 90,
        slaMinutes: 60,
        status: "breached",
      },
    ]);
    expect(countReviewSlaStatuses(records)).toEqual({
      total: 3,
      met: 1,
      atRisk: 1,
      breached: 1,
      pending: 0,
    });
  });

  it("treats the SLA and at-risk thresholds as inclusive boundaries", () => {
    const records = trackReviewSlaTurnaround(
      [
        { id: "a", requestedAt: T0, respondedAt: T0 + 60 * MIN },
        { id: "b", requestedAt: T0, respondedAt: T0 + 60 * MIN + 1 },
        { id: "c", requestedAt: T0, respondedAt: T0 + 48 * MIN },
        { id: "d", requestedAt: T0, respondedAt: T0 + 48 * MIN - 1 },
      ],
      60,
    );
    expect(records.map((r) => [r.id, r.status])).toEqual([
      ["a", "at_risk"],
      ["b", "breached"],
      ["c", "at_risk"],
      ["d", "met"],
    ]);
  });

  it("reports unanswered reviews as pending without a reference clock", () => {
    const records = trackReviewSlaTurnaround(
      [
        { id: "open", requestedAt: T0 },
        { id: "null", requestedAt: T0 + MIN, respondedAt: null },
      ],
      60,
    );
    expect(records.map((r) => [r.id, r.status, r.turnaroundMinutes, r.responded])).toEqual([
      ["open", "pending", null, false],
      ["null", "pending", null, false],
    ]);
    expect(countReviewSlaStatuses(records).pending).toBe(2);
  });

  it("measures unanswered reviews against options.now", () => {
    const records = trackReviewSlaTurnaround(
      [
        { id: "fresh", requestedAt: T0 + 100 * MIN },
        { id: "aging", requestedAt: T0 + 60 * MIN },
        { id: "stale", requestedAt: T0 },
        { id: "future", requestedAt: T0 + 200 * MIN },
      ],
      60,
      { now: T0 + 110 * MIN },
    );
    expect(records.map((r) => [r.id, r.status, r.turnaroundMinutes, r.respondedAt])).toEqual([
      ["stale", "breached", 110, null],
      ["aging", "at_risk", 50, null],
      ["fresh", "met", 10, null],
      ["future", "met", 0, null],
    ]);
    expect(countReviewSlaStatuses(records)).toEqual({
      total: 4,
      met: 2,
      atRisk: 1,
      breached: 1,
      pending: 0,
    });
  });

  it("does not use options.now for answered reviews", () => {
    const [record] = trackReviewSlaTurnaround(
      [{ id: "x", requestedAt: T0, respondedAt: T0 + 10 * MIN }],
      60,
      { now: T0 + 500 * MIN },
    );
    expect(record.turnaroundMinutes).toBe(10);
    expect(record.status).toBe("met");
  });

  it("honours a custom at-risk ratio", () => {
    const reviews: ReviewTurnaroundInput[] = [
      { id: "x", requestedAt: T0, respondedAt: T0 + 30 * MIN },
    ];
    expect(trackReviewSlaTurnaround(reviews, 60)[0].status).toBe("met");
    expect(trackReviewSlaTurnaround(reviews, 60, { atRiskRatio: 0.5 })[0].status).toBe("at_risk");
    expect(trackReviewSlaTurnaround(reviews, 60, { atRiskRatio: 1 })[0].status).toBe("met");
  });

  it("accepts ISO-8601 timestamps", () => {
    const [record] = trackReviewSlaTurnaround(
      [{ id: "iso", requestedAt: "2026-01-05T09:00:00Z", respondedAt: "2026-01-05T10:15:00Z" }],
      60,
    );
    expect(record.requestedAt).toBe(T0);
    expect(record.respondedAt).toBe(T0 + 75 * MIN);
    expect(record.turnaroundMinutes).toBe(75);
    expect(record.status).toBe("breached");
  });

  it("orders records by request time then id, independent of input order", () => {
    const reviews: ReviewTurnaroundInput[] = [
      { id: "b", requestedAt: T0 },
      { id: "c", requestedAt: T0 - MIN },
      { id: "a", requestedAt: T0 },
      { id: "B", requestedAt: T0 },
    ];
    const forward = trackReviewSlaTurnaround(reviews, 60);
    const backward = trackReviewSlaTurnaround([...reviews].reverse(), 60);
    expect(forward.map((r) => r.id)).toEqual(["c", "B", "a", "b"]);
    expect(backward).toEqual(forward);
  });

  it("counts zero-minute turnaround as met", () => {
    const [record] = trackReviewSlaTurnaround([{ id: "x", requestedAt: T0, respondedAt: T0 }], 60);
    expect(record.turnaroundMinutes).toBe(0);
    expect(record.status).toBe("met");
  });

  it("returns an empty list and zero counts for no reviews", () => {
    const records = trackReviewSlaTurnaround([], 60);
    expect(records).toEqual([]);
    expect(countReviewSlaStatuses(records)).toEqual({
      total: 0,
      met: 0,
      atRisk: 0,
      breached: 0,
      pending: 0,
    });
  });

  it("does not mutate its input", () => {
    const reviews: ReviewTurnaroundInput[] = [
      { id: "b", requestedAt: T0 + MIN, respondedAt: T0 + 2 * MIN },
      { id: "a", requestedAt: T0 },
    ];
    const snapshot = structuredClone(reviews);
    trackReviewSlaTurnaround(reviews, 60, { now: T0 + 5 * MIN });
    expect(reviews).toEqual(snapshot);
  });

  it("rejects invalid SLA and options", () => {
    const reviews: ReviewTurnaroundInput[] = [{ id: "x", requestedAt: T0 }];
    expect(() => trackReviewSlaTurnaround(reviews, 0)).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, -5)).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, Number.NaN)).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, 60, { atRiskRatio: 0 })).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, 60, { atRiskRatio: 1.5 })).toThrow(RangeError);
    expect(() => trackReviewSlaTurnaround(reviews, 60, { now: "not a date" })).toThrow(RangeError);
    expect(() =>
      trackReviewSlaTurnaround("nope" as unknown as ReviewTurnaroundInput[], 60),
    ).toThrow(TypeError);
  });

  it("rejects invalid reviews", () => {
    expect(() => trackReviewSlaTurnaround([{ id: "", requestedAt: T0 }], 60)).toThrow(TypeError);
    expect(() =>
      trackReviewSlaTurnaround([null as unknown as ReviewTurnaroundInput], 60),
    ).toThrow(TypeError);
    expect(() => trackReviewSlaTurnaround([{ id: "x", requestedAt: Number.NaN }], 60)).toThrow(
      RangeError,
    );
    expect(() =>
      trackReviewSlaTurnaround([{ id: "x", requestedAt: T0, respondedAt: "garbage" }], 60),
    ).toThrow(RangeError);
    expect(() =>
      trackReviewSlaTurnaround([{ id: "x", requestedAt: T0, respondedAt: T0 - 1 }], 60),
    ).toThrow(/before requestedAt/);
    expect(() =>
      trackReviewSlaTurnaround(
        [
          { id: "dup", requestedAt: T0 },
          { id: "dup", requestedAt: T0 + MIN },
        ],
        60,
      ),
    ).toThrow(/Duplicate review id/);
  });
});
