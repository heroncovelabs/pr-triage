import { describe, expect, it } from "vitest";
import { type DiffHunkRange, PROXIMITY_WINDOW, scoreDiffHunkOverlap } from "../src/diff_hunk_overlap_scorer.js";

function hunk(start: number, lineCount: number, path = "src/app.ts"): DiffHunkRange {
  return { path, start, lineCount };
}

describe("scoreDiffHunkOverlap", () => {
  it("scores a partial overlap by intersection, union and containment", () => {
    // Lines 10-19 and 15-24 share 15-19.
    expect(scoreDiffHunkOverlap(hunk(10, 10), hunk(15, 10))).toEqual({
      sameFile: true,
      intersectionLength: 5,
      overlapRatio: 0.3333,
      gap: 0,
      riskScore: 75,
      riskLevel: "high",
    });
  });

  it("gives identical hunks a full ratio and the maximum risk", () => {
    const result = scoreDiffHunkOverlap(hunk(42, 7), hunk(42, 7));
    expect(result.intersectionLength).toBe(7);
    expect(result.overlapRatio).toBe(1);
    expect(result.riskScore).toBe(100);
    expect(result.riskLevel).toBe("high");
  });

  it("gives maximum risk when one hunk sits entirely inside the other", () => {
    const result = scoreDiffHunkOverlap(hunk(1, 20), hunk(5, 5));
    expect(result.intersectionLength).toBe(5);
    expect(result.overlapRatio).toBe(0.25);
    expect(result.riskScore).toBe(100);
  });

  it("scores a single shared line as a medium risk", () => {
    // Lines 1-10 and 10-19 share only line 10.
    const result = scoreDiffHunkOverlap(hunk(1, 10), hunk(10, 10));
    expect(result.intersectionLength).toBe(1);
    expect(result.overlapRatio).toBe(0.0526);
    expect(result.riskScore).toBe(55);
    expect(result.riskLevel).toBe("medium");
  });

  it("scores touching hunks as a low risk with no intersection", () => {
    expect(scoreDiffHunkOverlap(hunk(1, 10), hunk(11, 5))).toEqual({
      sameFile: true,
      intersectionLength: 0,
      overlapRatio: 0,
      gap: 0,
      riskScore: 40,
      riskLevel: "low",
    });
  });

  it("decays risk with each untouched line up to the proximity window", () => {
    const scores = [0, 1, 2, 3, 4, 50].map((gap) => {
      const result = scoreDiffHunkOverlap(hunk(1, 10), hunk(11 + gap, 5));
      expect(result.gap).toBe(gap);
      return result.riskScore;
    });
    expect(scores).toEqual([40, 30, 20, 10, 0, 0]);
    expect(PROXIMITY_WINDOW).toBe(3);
    expect(scoreDiffHunkOverlap(hunk(1, 10), hunk(15, 5)).riskLevel).toBe("none");
  });

  it("is symmetric in its arguments", () => {
    const pairs: Array<[DiffHunkRange, DiffHunkRange]> = [
      [hunk(10, 10), hunk(15, 10)],
      [hunk(1, 20), hunk(5, 5)],
      [hunk(1, 10), hunk(13, 2)],
      [hunk(3, 0), hunk(1, 4)],
    ];
    for (const [a, b] of pairs) {
      expect(scoreDiffHunkOverlap(a, b)).toEqual(scoreDiffHunkOverlap(b, a));
    }
  });

  it("returns the same result on repeated calls without mutating inputs", () => {
    const a = hunk(10, 10);
    const b = hunk(15, 10);
    const first = scoreDiffHunkOverlap(a, b);
    expect(scoreDiffHunkOverlap(a, b)).toEqual(first);
    expect(a).toEqual(hunk(10, 10));
    expect(b).toEqual(hunk(15, 10));
  });

  it("never scores hunks on different files as conflicting", () => {
    expect(scoreDiffHunkOverlap(hunk(1, 10, "src/a.ts"), hunk(1, 10, "src/b.ts"))).toEqual({
      sameFile: false,
      intersectionLength: 0,
      overlapRatio: 0,
      gap: null,
      riskScore: 0,
      riskLevel: "none",
    });
  });

  it("treats equivalent path spellings as the same file", () => {
    const result = scoreDiffHunkOverlap(hunk(1, 10, "./src/app.ts"), hunk(5, 2, " src\\app.ts "));
    expect(result.sameFile).toBe(true);
    expect(result.intersectionLength).toBe(2);
  });

  it("treats paths case-sensitively", () => {
    expect(scoreDiffHunkOverlap(hunk(1, 10, "src/App.ts"), hunk(1, 10, "src/app.ts")).sameFile).toBe(false);
  });

  it("scores an insertion point inside another hunk as touching", () => {
    expect(scoreDiffHunkOverlap(hunk(1, 10), hunk(5, 0))).toEqual({
      sameFile: true,
      intersectionLength: 0,
      overlapRatio: 0,
      gap: 0,
      riskScore: 40,
      riskLevel: "low",
    });
  });

  it("handles two insertion points at the same line", () => {
    const result = scoreDiffHunkOverlap(hunk(0, 0), hunk(0, 0));
    expect(result.intersectionLength).toBe(0);
    expect(result.overlapRatio).toBe(0);
    expect(result.gap).toBe(0);
    expect(result.riskScore).toBe(40);
  });

  it("rejects invalid ranges", () => {
    expect(() => scoreDiffHunkOverlap(hunk(-1, 3), hunk(1, 1))).toThrow(/hunk a: start/);
    expect(() => scoreDiffHunkOverlap(hunk(1, 1), hunk(1.5, 3))).toThrow(/hunk b: start/);
    expect(() => scoreDiffHunkOverlap(hunk(1, -2), hunk(1, 1))).toThrow(/hunk a: lineCount/);
    expect(() => scoreDiffHunkOverlap(hunk(1, 1), hunk(1, Number.NaN))).toThrow(/hunk b: lineCount/);
    expect(() => scoreDiffHunkOverlap(hunk(1, 1, "  "), hunk(1, 1))).toThrow(/hunk a: path is empty/);
  });
});
