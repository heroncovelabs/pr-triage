import { describe, expect, it } from "vitest";
import { diffCoverage, parseLcovSummary } from "../src/coverage_diff.js";
import type { FileCoverage } from "../src/coverage_diff.js";

function cov(file: string, linesFound: number, linesHit: number): FileCoverage {
  const pct = linesFound === 0 ? 100 : Math.round((linesHit / linesFound) * 10000) / 100;
  return { file, linesFound, linesHit, pct };
}

describe("parseLcovSummary", () => {
  it("parses LF/LH summaries and sorts files by path", () => {
    const lcov = [
      "TN:",
      "SF:src/b.ts",
      "FN:1,b",
      "DA:1,1",
      "LF:4",
      "LH:3",
      "end_of_record",
      "SF:src/a.ts",
      "LF:3",
      "LH:1",
      "end_of_record",
    ].join("\n");

    expect(parseLcovSummary(lcov)).toEqual([
      { file: "src/a.ts", linesFound: 3, linesHit: 1, pct: 33.33 },
      { file: "src/b.ts", linesFound: 4, linesHit: 3, pct: 75 },
    ]);
  });

  it("falls back to DA entries when LF/LH are absent", () => {
    const lcov = "SF:src/x.ts\nDA:1,5\nDA:2,0\nDA:3,1\nend_of_record\n";

    expect(parseLcovSummary(lcov)).toEqual([
      { file: "src/x.ts", linesFound: 3, linesHit: 2, pct: 66.67 },
    ]);
  });

  it("prefers LF/LH over DA entries when both are present", () => {
    const lcov = "SF:src/x.ts\nDA:1,1\nLF:10\nLH:9\nend_of_record";

    expect(parseLcovSummary(lcov)[0]).toMatchObject({ linesFound: 10, linesHit: 9, pct: 90 });
  });

  it("handles CRLF line endings, surrounding whitespace and a missing final end_of_record", () => {
    const lcov = "SF:src/a.ts\r\n  LF:2 \r\nLH:1\r\n\r\nSF:src/b.ts\r\nLF:1\r\nLH:1";

    expect(parseLcovSummary(lcov)).toEqual([
      { file: "src/a.ts", linesFound: 2, linesHit: 1, pct: 50 },
      { file: "src/b.ts", linesFound: 1, linesHit: 1, pct: 100 },
    ]);
  });

  it("reports 100% for files with no instrumented lines", () => {
    expect(parseLcovSummary("SF:src/types.ts\nend_of_record")).toEqual([
      { file: "src/types.ts", linesFound: 0, linesHit: 0, pct: 100 },
    ]);
  });

  it("combines repeated records for the same file", () => {
    const lcov = "SF:a.ts\nLF:4\nLH:1\nend_of_record\nSF:a.ts\nLF:6\nLH:5\nend_of_record";

    expect(parseLcovSummary(lcov)).toEqual([
      { file: "a.ts", linesFound: 10, linesHit: 6, pct: 60 },
    ]);
  });

  it("returns an empty list for empty input", () => {
    expect(parseLcovSummary("")).toEqual([]);
    expect(parseLcovSummary("\n\nTN:\n")).toEqual([]);
  });

  it("rejects malformed counts with the offending line number", () => {
    expect(() => parseLcovSummary("SF:a.ts\nLF:abc")).toThrow('Invalid LF value on line 2: "abc"');
    expect(() => parseLcovSummary("SF:a.ts\nDA:1")).toThrow('Invalid DA hits value on line 2: ""');
  });

  it("rejects coverage entries outside of a record", () => {
    expect(() => parseLcovSummary("LF:3")).toThrow("LF entry outside of an SF record on line 1");
    expect(() => parseLcovSummary("SF:a.ts\nend_of_record\nLH:1")).toThrow(
      "LH entry outside of an SF record on line 3",
    );
  });

  it("rejects an empty SF path", () => {
    expect(() => parseLcovSummary("SF:\nLF:1")).toThrow("Empty SF path on line 1");
  });

  it("rejects more lines hit than found", () => {
    expect(() => parseLcovSummary("SF:a.ts\nLF:1\nLH:2\nend_of_record")).toThrow(
      "Invalid coverage for a.ts: 2 lines hit exceeds 1 lines found",
    );
  });
});

describe("diffCoverage", () => {
  it("computes per-file and total deltas with added and removed files", () => {
    const base = [cov("src/a.ts", 10, 5), cov("src/old.ts", 4, 4), cov("src/same.ts", 2, 1)];
    const head = [cov("src/new.ts", 5, 5), cov("src/same.ts", 2, 1), cov("src/a.ts", 10, 8)];

    expect(diffCoverage(base, head)).toEqual({
      files: [
        { file: "src/a.ts", status: "changed", basePct: 50, headPct: 80, deltaPct: 30 },
        { file: "src/new.ts", status: "added", basePct: null, headPct: 100, deltaPct: null },
        { file: "src/old.ts", status: "removed", basePct: 100, headPct: null, deltaPct: null },
        { file: "src/same.ts", status: "unchanged", basePct: 50, headPct: 50, deltaPct: 0 },
      ],
      total: {
        base: { linesFound: 16, linesHit: 10, pct: 62.5 },
        head: { linesFound: 17, linesHit: 14, pct: 82.35 },
        deltaPct: 19.85,
      },
    });
  });

  it("reports negative deltas for coverage regressions", () => {
    const report = diffCoverage([cov("a.ts", 3, 3)], [cov("a.ts", 3, 1)]);

    expect(report.files).toEqual([
      { file: "a.ts", status: "changed", basePct: 100, headPct: 33.33, deltaPct: -66.67 },
    ]);
    expect(report.total.deltaPct).toBe(-66.67);
  });

  it("computes deltas from unrounded percentages", () => {
    // 1/3 -> 2/6 is identical coverage even though counts differ.
    const report = diffCoverage([cov("a.ts", 3, 1)], [cov("a.ts", 6, 2)]);

    expect(report.files[0]).toMatchObject({ status: "unchanged", deltaPct: 0 });
    expect(Object.is(report.files[0].deltaPct, -0)).toBe(false);
    expect(Object.is(report.total.deltaPct, -0)).toBe(false);
  });

  it("omits small changes below minDeltaPct but keeps added/removed files and full totals", () => {
    const base = [cov("big.ts", 10, 2), cov("gone.ts", 1, 0), cov("small.ts", 100, 50)];
    const head = [cov("big.ts", 10, 9), cov("fresh.ts", 1, 1), cov("small.ts", 100, 51)];

    const report = diffCoverage(base, head, { minDeltaPct: 5 });

    expect(report.files.map((f) => [f.file, f.status])).toEqual([
      ["big.ts", "changed"],
      ["fresh.ts", "added"],
      ["gone.ts", "removed"],
    ]);
    expect(report.total.base).toEqual({ linesFound: 111, linesHit: 52, pct: 46.85 });
    expect(report.total.head).toEqual({ linesFound: 111, linesHit: 61, pct: 54.95 });
  });

  it("treats minDeltaPct as an inclusive threshold on the absolute delta", () => {
    const report = diffCoverage(
      [cov("up.ts", 10, 5), cov("down.ts", 10, 5)],
      [cov("up.ts", 10, 6), cov("down.ts", 10, 4)],
      { minDeltaPct: 10 },
    );

    expect(report.files.map((f) => [f.file, f.deltaPct])).toEqual([
      ["down.ts", -10],
      ["up.ts", 10],
    ]);
    expect(diffCoverage([cov("a.ts", 10, 5)], [cov("a.ts", 10, 6)], { minDeltaPct: 10.01 }).files)
      .toEqual([]);
  });

  it("handles empty reports on either side", () => {
    expect(diffCoverage([], [])).toEqual({
      files: [],
      total: {
        base: { linesFound: 0, linesHit: 0, pct: 100 },
        head: { linesFound: 0, linesHit: 0, pct: 100 },
        deltaPct: 0,
      },
    });

    const report = diffCoverage([], [cov("a.ts", 4, 1)]);
    expect(report.files).toEqual([
      { file: "a.ts", status: "added", basePct: null, headPct: 25, deltaPct: null },
    ]);
    expect(report.total.deltaPct).toBe(-75);
  });

  it("rejects invalid minDeltaPct values", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => diffCoverage([], [], { minDeltaPct: bad })).toThrow(
        "minDeltaPct must be a non-negative finite number",
      );
    }
  });

  it("rejects duplicate files within one side", () => {
    expect(() => diffCoverage([cov("a.ts", 1, 1), cov("a.ts", 1, 0)], [])).toThrow(
      "Duplicate file in base coverage: a.ts",
    );
    expect(() => diffCoverage([], [cov("b.ts", 1, 1), cov("b.ts", 1, 0)])).toThrow(
      "Duplicate file in head coverage: b.ts",
    );
  });

  it("is deterministic regardless of input order and does not mutate inputs", () => {
    const base = [cov("c.ts", 4, 2), cov("a.ts", 2, 2), cov("b.ts", 8, 1)];
    const head = [cov("b.ts", 8, 4), cov("c.ts", 4, 4), cov("a.ts", 2, 1)];
    const baseSnapshot = structuredClone(base);
    const headSnapshot = structuredClone(head);

    const first = diffCoverage(base, head);
    const second = diffCoverage([...base].reverse(), [...head].reverse());

    expect(second).toEqual(first);
    expect(first.files.map((f) => f.file)).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(base).toEqual(baseSnapshot);
    expect(head).toEqual(headSnapshot);
  });

  it("works end to end with parsed LCOV text", () => {
    const base = parseLcovSummary("SF:src/a.ts\nLF:4\nLH:2\nend_of_record\n");
    const head = parseLcovSummary("SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,0\nend_of_record\n");

    expect(diffCoverage(base, head).files).toEqual([
      { file: "src/a.ts", status: "changed", basePct: 50, headPct: 75, deltaPct: 25 },
    ]);
  });
});
