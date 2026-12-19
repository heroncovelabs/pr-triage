import { describe, expect, it } from "vitest";
import {
  evaluateCoverageGate,
  formatCoverageGateMd,
  type FileCoverageSummary,
} from "../src/coverage_delta_gate.js";

function cov(
  file: string,
  covered: number,
  total: number,
  branches?: [number, number],
): FileCoverageSummary {
  return {
    file,
    lines: { covered, total },
    ...(branches ? { branches: { covered: branches[0], total: branches[1] } } : {}),
  };
}

describe("evaluateCoverageGate", () => {
  it("passes when coverage is unchanged and no files changed", () => {
    const files = [cov("src/a.ts", 8, 10, [3, 4]), cov("src/b.ts", 5, 5)];
    const verdict = evaluateCoverageGate(files, files);
    expect(verdict.passed).toBe(true);
    expect(verdict.patchFiles).toEqual([]);
    expect(verdict.offenders).toEqual([]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.totals.lines).toEqual({ basePct: 86.67, headPct: 86.67, deltaPct: 0 });
    expect(verdict.totals.branches).toEqual({ basePct: 75, headPct: 75, deltaPct: 0 });
  });

  it("applies default thresholds of 80% patch and 0 pts drop", () => {
    const verdict = evaluateCoverageGate([], [cov("src/a.ts", 1, 1)]);
    expect(verdict.minPatchCoveragePct).toBe(80);
    expect(verdict.maxTotalDropPct).toBe(0);
  });

  it("auto-detects added files and files whose counts changed", () => {
    const base = [cov("src/same.ts", 5, 10), cov("src/edit.ts", 5, 10), cov("src/gone.ts", 1, 1)];
    const head = [cov("src/same.ts", 5, 10), cov("src/edit.ts", 9, 10), cov("src/new.ts", 10, 10)];
    const verdict = evaluateCoverageGate(base, head, { maxTotalDropPct: 100 });
    expect(verdict.patchFiles.map((f) => f.file)).toEqual(["src/edit.ts", "src/new.ts"]);
  });

  it("treats a change in branch counts alone as a changed file", () => {
    const base = [cov("src/a.ts", 10, 10, [2, 2])];
    const head = [cov("src/a.ts", 10, 10, [2, 4])];
    const verdict = evaluateCoverageGate(base, head, { maxTotalDropPct: 100 });
    expect(verdict.patchFiles).toEqual([{ file: "src/a.ts", linePct: 100, branchPct: 50 }]);
    expect(verdict.offenders).toEqual([
      { file: "src/a.ts", linePct: 100, branchPct: 50, failedMetrics: ["branches"], shortfallPct: 30 },
    ]);
  });

  it("uses explicit changedFiles, deduplicating and ignoring paths missing from head", () => {
    const base = [cov("src/a.ts", 1, 10)];
    const head = [cov("src/a.ts", 1, 10), cov("src/b.ts", 9, 10)];
    const verdict = evaluateCoverageGate(base, head, {
      changedFiles: ["src/a.ts", "src/a.ts", "src/deleted.ts"],
    });
    expect(verdict.patchFiles.map((f) => f.file)).toEqual(["src/a.ts"]);
    expect(verdict.offenders.map((o) => o.file)).toEqual(["src/a.ts"]);
    expect(verdict.offenders[0].shortfallPct).toBe(70);
  });

  it("sorts offenders by shortfall descending, then by path", () => {
    const head = [
      cov("src/c.ts", 7, 10),
      cov("src/a.ts", 7, 10),
      cov("src/z.ts", 2, 10),
      cov("src/ok.ts", 8, 10),
      cov("src/b.ts", 10, 10, [1, 4]),
    ];
    const verdict = evaluateCoverageGate([], head);
    expect(verdict.offenders.map((o) => [o.file, o.shortfallPct])).toEqual([
      ["src/z.ts", 60],
      ["src/b.ts", 55],
      ["src/a.ts", 10],
      ["src/c.ts", 10],
    ]);
    expect(verdict.passed).toBe(false);
  });

  it("reports the largest shortfall when both metrics fail", () => {
    const verdict = evaluateCoverageGate([], [cov("src/a.ts", 5, 10, [7, 10])]);
    expect(verdict.offenders[0]).toEqual({
      file: "src/a.ts",
      linePct: 50,
      branchPct: 70,
      failedMetrics: ["lines", "branches"],
      shortfallPct: 30,
    });
  });

  it("treats a file at exactly the minimum as passing", () => {
    const verdict = evaluateCoverageGate([], [cov("src/a.ts", 8, 10, [4, 5])]);
    expect(verdict.offenders).toEqual([]);
    expect(verdict.passed).toBe(true);
  });

  it("treats files without lines as fully covered and skips missing or empty branches", () => {
    const head = [cov("src/types.ts", 0, 0), cov("src/b.ts", 9, 10, [0, 0])];
    const verdict = evaluateCoverageGate([], head);
    expect(verdict.patchFiles).toEqual([
      { file: "src/b.ts", linePct: 90, branchPct: null },
      { file: "src/types.ts", linePct: 100, branchPct: null },
    ]);
    expect(verdict.totals.branches).toEqual({ basePct: null, headPct: null, deltaPct: null });
    expect(verdict.passed).toBe(true);
  });

  it("fails when total line coverage drops more than allowed", () => {
    const base = [cov("src/a.ts", 90, 100), cov("src/b.ts", 100, 100)];
    const head = [cov("src/a.ts", 90, 100), cov("src/b.ts", 100, 100), cov("src/c.ts", 80, 100)];
    const strict = evaluateCoverageGate(base, head);
    expect(strict.totals.lines).toEqual({ basePct: 95, headPct: 90, deltaPct: -5 });
    expect(strict.offenders).toEqual([]);
    expect(strict.passed).toBe(false);
    expect(strict.failures).toEqual([
      "Total lines coverage dropped by 5 pts (max allowed 0)",
    ]);

    expect(evaluateCoverageGate(base, head, { maxTotalDropPct: 5 }).passed).toBe(true);
    expect(evaluateCoverageGate(base, head, { maxTotalDropPct: 4.99 }).passed).toBe(false);
  });

  it("fails when total branch coverage drops more than allowed", () => {
    const base = [cov("src/a.ts", 10, 10, [10, 10])];
    const head = [cov("src/a.ts", 10, 10, [10, 10]), cov("src/b.ts", 10, 10, [5, 10])];
    const verdict = evaluateCoverageGate(base, head, { minPatchCoveragePct: 0, maxTotalDropPct: 10 });
    expect(verdict.totals.branches).toEqual({ basePct: 100, headPct: 75, deltaPct: -25 });
    expect(verdict.failures).toEqual([
      "Total branches coverage dropped by 25 pts (max allowed 10)",
    ]);
  });

  it("does not compare branch totals when the baseline has no branch data", () => {
    const verdict = evaluateCoverageGate([cov("src/a.ts", 1, 1)], [cov("src/a.ts", 1, 1, [9, 10])]);
    expect(verdict.totals.branches).toEqual({ basePct: null, headPct: 90, deltaPct: null });
    expect(verdict.passed).toBe(true);
  });

  it("allows coverage increases regardless of maxTotalDropPct", () => {
    const verdict = evaluateCoverageGate([cov("src/a.ts", 5, 10)], [cov("src/a.ts", 10, 10)]);
    expect(verdict.totals.lines.deltaPct).toBe(50);
    expect(verdict.passed).toBe(true);
  });

  it("handles empty inputs", () => {
    const verdict = evaluateCoverageGate([], []);
    expect(verdict.passed).toBe(true);
    expect(verdict.totals.lines).toEqual({ basePct: null, headPct: null, deltaPct: null });
  });

  it("skips the total drop check when there is no baseline", () => {
    const verdict = evaluateCoverageGate([], [cov("src/a.ts", 9, 10)]);
    expect(verdict.totals.lines).toEqual({ basePct: null, headPct: 90, deltaPct: null });
    expect(verdict.passed).toBe(true);
  });

  it("is deterministic and does not mutate inputs", () => {
    const base = [cov("src/b.ts", 1, 2), cov("src/a.ts", 3, 4)];
    const head = [cov("src/b.ts", 1, 3), cov("src/a.ts", 1, 4)];
    const changedFiles = ["src/b.ts", "src/a.ts"];
    const snapshot = JSON.stringify([base, head, changedFiles]);
    const first = evaluateCoverageGate(base, head, { changedFiles });
    const second = evaluateCoverageGate(base, head, { changedFiles });
    expect(second).toEqual(first);
    expect(JSON.stringify([base, head, changedFiles])).toBe(snapshot);
  });

  it("rejects malformed input", () => {
    expect(() => evaluateCoverageGate([cov("a", 1, 1), cov("a", 1, 1)], [])).toThrow(/Duplicate/);
    expect(() => evaluateCoverageGate([], [cov("", 1, 1)])).toThrow(/Empty file path/);
    expect(() => evaluateCoverageGate([], [cov("a", 2, 1)])).toThrow(/exceeds/);
    expect(() => evaluateCoverageGate([], [cov("a", -1, 1)])).toThrow(/non-negative integers/);
    expect(() => evaluateCoverageGate([], [cov("a", 1, 1, [1.5, 2])])).toThrow(/branches/);
    expect(() => evaluateCoverageGate([], [], { minPatchCoveragePct: 101 })).toThrow(RangeError);
    expect(() => evaluateCoverageGate([], [], { maxTotalDropPct: -1 })).toThrow(RangeError);
    expect(() => evaluateCoverageGate([], [], { maxTotalDropPct: Number.NaN })).toThrow(RangeError);
  });
});

describe("formatCoverageGateMd", () => {
  it("renders a passing verdict without offender sections", () => {
    const verdict = evaluateCoverageGate([cov("src/a.ts", 8, 10)], [cov("src/a.ts", 9, 10)]);
    expect(formatCoverageGateMd(verdict)).toBe(
      [
        "## Coverage gate: PASSED",
        "",
        "Minimum patch coverage: 80% · Max total drop: 0 pts",
        "",
        "| Metric | Base | Head | Delta |",
        "| --- | --- | --- | --- |",
        "| lines | 80.00% | 90.00% | +10.00 |",
        "| branches | n/a | n/a | n/a |",
        "",
      ].join("\n"),
    );
  });

  it("renders offenders and failures for a failing verdict", () => {
    const base = [cov("src/a.ts", 10, 10, [4, 4])];
    const head = [cov("src/a.ts", 10, 10, [4, 4]), cov("src/x|y.ts", 5, 10, [1, 4])];
    const md = formatCoverageGateMd(evaluateCoverageGate(base, head, { maxTotalDropPct: 50 }));
    expect(md).toBe(
      [
        "## Coverage gate: FAILED",
        "",
        "Minimum patch coverage: 80% · Max total drop: 50 pts",
        "",
        "| Metric | Base | Head | Delta |",
        "| --- | --- | --- | --- |",
        "| lines | 100.00% | 75.00% | -25.00 |",
        "| branches | 100.00% | 62.50% | -37.50 |",
        "",
        "### Files below patch minimum",
        "",
        "| File | Lines | Branches | Shortfall |",
        "| --- | --- | --- | --- |",
        "| src/x\\|y.ts | 50.00% | 25.00% | 55.00 pts |",
        "",
        "### Failures",
        "",
        "- src/x|y.ts is 55 pts below the 80% patch minimum (lines, branches)",
        "",
      ].join("\n"),
    );
  });
});
