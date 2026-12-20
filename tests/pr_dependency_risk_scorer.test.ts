import { describe, expect, it } from "vitest";
import {
  scorePrDependencyRisk,
  type PullDependencies,
  type RiskFinding,
} from "../src/pr_dependency_risk_scorer.js";

const pr = (id: number, blockedBy: number[] = [], state?: PullDependencies["state"]): PullDependencies =>
  state === undefined ? { id, blockedBy } : { id, blockedBy, state };

const levels = (pulls: PullDependencies[]): Record<number, string> =>
  Object.fromEntries(scorePrDependencyRisk(pulls).pulls.map((p) => [p.id, p.level]));

describe("scorePrDependencyRisk", () => {
  it("returns an empty report for no pulls", () => {
    expect(scorePrDependencyRisk([])).toEqual({ pulls: [], findings: [] });
  });

  it("scores independent PRs as low risk", () => {
    expect(scorePrDependencyRisk([pr(2), { id: 1 }])).toEqual({
      pulls: [
        { id: 1, level: "low", openBlockers: [], depth: 0, dependents: 0, reasons: [] },
        { id: 2, level: "low", openBlockers: [], depth: 0, dependents: 0, reasons: [] },
      ],
      findings: [],
    });
  });

  it("scores a short chain by depth and dependents", () => {
    const report = scorePrDependencyRisk([pr(3, [2]), pr(2, [1]), pr(1)]);
    expect(report.findings).toEqual([]);
    expect(report.pulls).toEqual([
      { id: 1, level: "low", openBlockers: [], depth: 0, dependents: 2, reasons: ["blocks 2 open PRs"] },
      {
        id: 2,
        level: "medium",
        openBlockers: [1],
        depth: 1,
        dependents: 1,
        reasons: ["blocker chain depth 1", "blocks 1 open PR"],
      },
      { id: 3, level: "medium", openBlockers: [2], depth: 2, dependents: 0, reasons: ["blocker chain depth 2"] },
    ]);
  });

  it("marks PRs at the end of a long chain as high risk", () => {
    expect(levels([pr(1), pr(2, [1]), pr(3, [2]), pr(4, [3])])).toEqual({
      1: "medium",
      2: "medium",
      3: "medium",
      4: "high",
    });
  });

  it("uses the longest path through diamond-shaped dependencies", () => {
    const report = scorePrDependencyRisk([pr(1), pr(2, [1]), pr(3, [1, 2]), pr(4, [2, 3])]);
    expect(report.pulls.map((p) => [p.id, p.depth, p.dependents])).toEqual([
      [1, 0, 3],
      [2, 1, 2],
      [3, 2, 1],
      [4, 3, 0],
    ]);
  });

  it("marks an unblocked PR with many dependents as medium risk", () => {
    expect(levels([pr(1), pr(2, [1]), pr(3, [1]), pr(4, [1])])[1]).toBe("medium");
    expect(levels([pr(1), pr(2, [1]), pr(3, [1])])[1]).toBe("low");
  });

  it("treats merged blockers as resolved and omits non-open PRs from scores", () => {
    const report = scorePrDependencyRisk([pr(1, [], "merged"), pr(2, [1]), pr(3, [], "closed")]);
    expect(report.findings).toEqual([]);
    expect(report.pulls).toEqual([
      { id: 2, level: "low", openBlockers: [], depth: 0, dependents: 0, reasons: [] },
    ]);
  });

  it("reports a cycle and marks its members critical", () => {
    const report = scorePrDependencyRisk([pr(3, [1]), pr(1, [2]), pr(2, [3]), pr(4)]);
    expect(report.findings).toEqual<RiskFinding[]>([
      { kind: "cycle", prs: [1, 2, 3], detail: "Blocker cycle: #1 -> #2 -> #3" },
    ]);
    const cycleMember = report.pulls.find((p) => p.id === 1);
    expect(cycleMember).toEqual({
      id: 1,
      level: "critical",
      openBlockers: [2],
      depth: null,
      dependents: 2,
      reasons: ["part of a blocker cycle", "blocks 2 open PRs"],
    });
    expect(levels([pr(3, [1]), pr(1, [2]), pr(2, [3]), pr(4)])).toEqual({
      1: "critical",
      2: "critical",
      3: "critical",
      4: "low",
    });
  });

  it("treats a self-blocking PR as a one-member cycle", () => {
    const report = scorePrDependencyRisk([pr(7, [7])]);
    expect(report.findings).toEqual([{ kind: "cycle", prs: [7], detail: "Blocker cycle: #7" }]);
    expect(report.pulls[0]).toMatchObject({ level: "critical", depth: null, dependents: 0 });
  });

  it("reports separate cycles in a stable order", () => {
    const report = scorePrDependencyRisk([pr(9, [8]), pr(8, [9]), pr(2, [1]), pr(1, [2])]);
    expect(report.findings.map((f) => f.prs)).toEqual([
      [1, 2],
      [8, 9],
    ]);
  });

  it("does not treat a cycle broken by a merged PR as a cycle", () => {
    const report = scorePrDependencyRisk([pr(1, [2]), pr(2, [1], "merged")]);
    expect(report.findings).toEqual([]);
    expect(report.pulls[0].level).toBe("low");
  });

  it("marks PRs waiting on a cycle as high risk", () => {
    const report = scorePrDependencyRisk([pr(1, [2]), pr(2, [1]), pr(3, [1]), pr(4, [3])]);
    const byId = Object.fromEntries(report.pulls.map((p) => [p.id, p]));
    expect(byId[3]).toMatchObject({ level: "high", depth: 1, reasons: ["waits on a PR that cannot land", "blocker chain depth 1", "blocks 1 open PR"] });
    expect(byId[4]).toMatchObject({ level: "high", depth: 2 });
  });

  it("reports unknown and closed blockers and propagates the risk", () => {
    const report = scorePrDependencyRisk([pr(1, [99, 5]), pr(5, [], "closed"), pr(2, [1]), pr(3, [6])]);
    expect(report.findings).toEqual<RiskFinding[]>([
      { kind: "missing-blocker", prs: [1, 99], detail: "#1 is blocked by unknown PR #99" },
      { kind: "missing-blocker", prs: [3, 6], detail: "#3 is blocked by unknown PR #6" },
      { kind: "closed-blocker", prs: [1, 5], detail: "#1 is blocked by closed PR #5" },
    ]);
    expect(report.pulls).toEqual([
      {
        id: 1,
        level: "high",
        openBlockers: [],
        depth: 0,
        dependents: 1,
        reasons: ["blocked by a closed or unknown PR", "blocks 1 open PR"],
      },
      {
        id: 2,
        level: "high",
        openBlockers: [1],
        depth: 1,
        dependents: 0,
        reasons: ["waits on a PR that cannot land", "blocker chain depth 1"],
      },
      { id: 3, level: "high", openBlockers: [], depth: 0, dependents: 0, reasons: ["blocked by a closed or unknown PR"] },
    ]);
  });

  it("deduplicates and sorts declared blockers", () => {
    const report = scorePrDependencyRisk([pr(1), pr(2), pr(3, [2, 1, 2])]);
    expect(report.pulls[2].openBlockers).toEqual([1, 2]);
    expect(report.pulls[0].dependents).toBe(1);
  });

  it("is independent of input order", () => {
    const pulls = [pr(1, [2]), pr(2, [1]), pr(3, [1, 42]), pr(4), pr(5, [4]), pr(6, [], "closed"), pr(7, [6])];
    const reversed = [...pulls].reverse().map((p) => ({ ...p, blockedBy: [...(p.blockedBy ?? [])].reverse() }));
    expect(scorePrDependencyRisk(reversed)).toEqual(scorePrDependencyRisk(pulls));
  });

  it("does not mutate its input", () => {
    const pulls = [pr(2, [3, 1]), pr(1), pr(3)];
    const snapshot = structuredClone(pulls);
    scorePrDependencyRisk(pulls);
    expect(pulls).toEqual(snapshot);
  });

  it("rejects invalid and duplicate PR numbers", () => {
    expect(() => scorePrDependencyRisk([pr(0)])).toThrow("Invalid PR number for pull");
    expect(() => scorePrDependencyRisk([pr(1.5)])).toThrow("got 1.5");
    expect(() => scorePrDependencyRisk([pr(1, [-2])])).toThrow("Invalid PR number in blockers of #1");
    expect(() => scorePrDependencyRisk([pr(1), pr(1)])).toThrow("Duplicate PR #1");
  });
});
