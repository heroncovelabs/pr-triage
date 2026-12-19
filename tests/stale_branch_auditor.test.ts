import { describe, expect, it } from "vitest";
import { auditStaleBranches } from "../src/stale_branch_auditor.js";
import type { BranchInfo, StaleBranchAuditOptions } from "../src/stale_branch_auditor.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1);

function branch(name: string, ageDays: number, merged = false): BranchInfo {
  return { name, lastCommitAt: NOW - ageDays * DAY, merged };
}

const OPTIONS: StaleBranchAuditOptions = {
  now: NOW,
  staleAfterMs: 30 * DAY,
  protectedBranches: ["main", "release/*"],
};

function names(list: ReadonlyArray<{ name: string }>): string[] {
  return list.map((b) => b.name);
}

describe("auditStaleBranches", () => {
  it("classifies protected, merged, stale and active branches", () => {
    const report = auditStaleBranches(
      [
        branch("main", 400, false),
        branch("release/1.0", 200, true),
        branch("feature/done", 2, true),
        branch("feature/old-merged", 90, true),
        branch("feature/abandoned", 45),
        branch("feature/wip", 3),
      ],
      OPTIONS,
    );

    expect(report.totalBranches).toBe(6);
    expect(report.now).toBe(NOW);
    expect(report.staleAfterMs).toBe(30 * DAY);
    expect(names(report.protected)).toEqual(["main", "release/1.0"]);
    expect(names(report.mergedSafeToDelete)).toEqual(["feature/done", "feature/old-merged"]);
    expect(names(report.staleUnmerged)).toEqual(["feature/abandoned"]);
    expect(names(report.active)).toEqual(["feature/wip"]);
  });

  it("reports age and preserves branch details", () => {
    const report = auditStaleBranches([branch("feature/abandoned", 45)], OPTIONS);
    expect(report.staleUnmerged).toEqual([
      { name: "feature/abandoned", lastCommitAt: NOW - 45 * DAY, merged: false, ageMs: 45 * DAY },
    ]);
  });

  it("treats an age exactly at the threshold as stale", () => {
    const report = auditStaleBranches(
      [
        { name: "at-threshold", lastCommitAt: NOW - 30 * DAY, merged: false },
        { name: "just-under", lastCommitAt: NOW - 30 * DAY + 1, merged: false },
      ],
      OPTIONS,
    );
    expect(names(report.staleUnmerged)).toEqual(["at-threshold"]);
    expect(names(report.active)).toEqual(["just-under"]);
  });

  it("accepts a commit exactly at the reference clock", () => {
    const report = auditStaleBranches([branch("fresh", 0)], OPTIONS);
    expect(report.active).toEqual([
      { name: "fresh", lastCommitAt: NOW, merged: false, ageMs: 0 },
    ]);
  });

  it("marks every unmerged branch stale when staleAfterMs is zero", () => {
    const report = auditStaleBranches([branch("fresh", 0), branch("old", 10)], {
      now: NOW,
      staleAfterMs: 0,
    });
    expect(names(report.staleUnmerged)).toEqual(["fresh", "old"]);
    expect(report.active).toEqual([]);
  });

  it("never proposes protected branches for deletion, even when merged or stale", () => {
    const report = auditStaleBranches(
      [branch("main", 1000, true), branch("release/2.0", 1000, false)],
      OPTIONS,
    );
    expect(names(report.protected)).toEqual(["main", "release/2.0"]);
    expect(report.mergedSafeToDelete).toEqual([]);
    expect(report.staleUnmerged).toEqual([]);
  });

  it("matches protected names exactly unless the pattern ends in *", () => {
    const report = auditStaleBranches(
      [branch("main-backup", 100, true), branch("release", 100, true), branch("release/x", 1)],
      OPTIONS,
    );
    expect(names(report.protected)).toEqual(["release/x"]);
    expect(names(report.mergedSafeToDelete)).toEqual(["main-backup", "release"]);
  });

  it("protects everything with a bare * pattern", () => {
    const report = auditStaleBranches([branch("a", 100, true), branch("b", 1)], {
      ...OPTIONS,
      protectedBranches: ["*"],
    });
    expect(names(report.protected)).toEqual(["a", "b"]);
  });

  it("works without a protected list", () => {
    const report = auditStaleBranches([branch("main", 100, true)], {
      now: NOW,
      staleAfterMs: DAY,
    });
    expect(report.protected).toEqual([]);
    expect(names(report.mergedSafeToDelete)).toEqual(["main"]);
  });

  it("returns empty buckets for no branches", () => {
    expect(auditStaleBranches([], OPTIONS)).toEqual({
      now: NOW,
      staleAfterMs: 30 * DAY,
      totalBranches: 0,
      protected: [],
      mergedSafeToDelete: [],
      staleUnmerged: [],
      active: [],
    });
  });

  it("is independent of input order and sorts by code unit", () => {
    const input = [
      branch("b", 40),
      branch("B", 40),
      branch("a", 40),
      branch("feature/z", 1, true),
      branch("feature/a", 1, true),
    ];
    const forward = auditStaleBranches(input, OPTIONS);
    const reversed = auditStaleBranches([...input].reverse(), OPTIONS);
    expect(reversed).toEqual(forward);
    expect(names(forward.staleUnmerged)).toEqual(["B", "a", "b"]);
    expect(names(forward.mergedSafeToDelete)).toEqual(["feature/a", "feature/z"]);
  });

  it("does not mutate its inputs", () => {
    const input = [branch("b", 40), branch("a", 1)];
    const protectedBranches = ["main"];
    const snapshot = JSON.parse(JSON.stringify(input));
    auditStaleBranches(input, { now: NOW, staleAfterMs: DAY, protectedBranches });
    expect(input).toEqual(snapshot);
    expect(protectedBranches).toEqual(["main"]);
  });

  it("rejects duplicate branch names", () => {
    expect(() => auditStaleBranches([branch("dup", 1), branch("dup", 2)], OPTIONS)).toThrow(
      /Duplicate branch "dup"/,
    );
  });

  it("rejects commits after the reference clock", () => {
    expect(() =>
      auditStaleBranches([{ name: "future", lastCommitAt: NOW + 1, merged: false }], OPTIONS),
    ).toThrow(RangeError);
  });

  it("rejects invalid branch fields", () => {
    expect(() => auditStaleBranches([branch("", 1)], OPTIONS)).toThrow(TypeError);
    expect(() =>
      auditStaleBranches([{ name: "x", lastCommitAt: Number.NaN, merged: false }], OPTIONS),
    ).toThrow(RangeError);
    expect(() =>
      auditStaleBranches(
        [{ name: "x", lastCommitAt: NOW, merged: "yes" as unknown as boolean }],
        OPTIONS,
      ),
    ).toThrow(TypeError);
  });

  it("rejects invalid options", () => {
    expect(() => auditStaleBranches([], { now: Number.NaN, staleAfterMs: DAY })).toThrow(
      RangeError,
    );
    expect(() => auditStaleBranches([], { now: NOW, staleAfterMs: -1 })).toThrow(RangeError);
    expect(() =>
      auditStaleBranches([], { now: NOW, staleAfterMs: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
    expect(() =>
      auditStaleBranches([], { now: NOW, staleAfterMs: DAY, protectedBranches: [""] }),
    ).toThrow(TypeError);
  });
});
