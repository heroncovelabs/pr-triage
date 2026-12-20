import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  DEFAULT_BASE_BRANCH,
  DEFAULT_STALE_AFTER_MS,
  detectStaleBranches,
} from "../src/branch_staleness_detector.js";
import type { BranchInput, StaleBranchFinding } from "../src/branch_staleness_detector.js";

const NOW = Date.UTC(2026, 5, 1);
const THRESHOLD = 30 * DAY_MS;

function branch(name: string, ageDays: number, from = NOW): BranchInput {
  return { name, lastCommitAt: from - ageDays * DAY_MS };
}

const BASE = branch("main", 0);

function names(list: readonly StaleBranchFinding[]): string[] {
  return list.map((f) => f.name);
}

describe("detectStaleBranches", () => {
  it("flags stale branches and omits fresh ones and the base branch", () => {
    const findings = detectStaleBranches(
      [
        BASE,
        branch("feature/abandoned", 45),
        {
          name: "feature/stale",
          lastCommitAt: Date.UTC(2026, 0, 1),
        },
        branch("feature/wip", 3),
      ],
      { thresholdMs: THRESHOLD },
    );
    expect(names(findings)).toEqual(["feature/abandoned", "feature/stale"]);
    expect(findings.every((f) => f.ageMs >= THRESHOLD)).toBe(true);
  });

  it("reports age, reference clock, threshold and ratio for each finding", () => {
    const finding = detectStaleBranches(
      [branch("main", 10), branch("feature/abandoned", 60)],
      { thresholdMs: THRESHOLD },
    )[0];
    expect(finding).toEqual({
      name: "feature/abandoned",
      lastCommitAt: NOW - 60 * DAY_MS,
      now: NOW - 10 * DAY_MS,
      ageMs: 50 * DAY_MS,
      ageDays: 50,
      thresholdMs: THRESHOLD,
      stalenessRatio: 50 / 30,
    });
  });

  it("uses the base branch last commit as the staleness reference", () => {
    // The base moved 5 days ago, so a branch last touched 35 days ago is 30 days stale.
    const findings = detectStaleBranches([branch("main", 5), branch("feature/x", 35)], {
      thresholdMs: THRESHOLD,
      baseBranch: "main",
    });
    expect(names(findings)).toEqual(["feature/x"]);
    expect(findings[0].ageMs).toBe(THRESHOLD);
    expect(findings[0].now).toBe(NOW - 5 * DAY_MS);
  });

  it("honours a custom base branch name", () => {
    const findings = detectStaleBranches(
      [branch("trunk", 0), branch("main", 100), branch("feature/old", 40)],
      { thresholdMs: THRESHOLD, baseBranch: "trunk" },
    );
    expect(names(findings)).toEqual(["feature/old", "main"]);
  });

  it("prefers an explicit now over the base branch timestamp", () => {
    const findings = detectStaleBranches([branch("main", 10), branch("feature/old", 45)], {
      thresholdMs: THRESHOLD,
      now: NOW,
    });
    expect(findings[0].now).toBe(NOW);
    expect(findings[0].ageMs).toBe(45 * DAY_MS);
    expect(findings[0].ageDays).toBe(45);
  });

  it("treats an age exactly at the threshold as stale", () => {
    const findings = detectStaleBranches(
      [
        BASE,
        { name: "at-threshold", lastCommitAt: NOW - THRESHOLD },
        { name: "just-under", lastCommitAt: NOW - THRESHOLD + 1 },
      ],
      { thresholdMs: THRESHOLD },
    );
    expect(names(findings)).toEqual(["at-threshold"]);
  });

  it("reports a branch at the reference clock as age zero when the threshold is zero", () => {
    const findings = detectStaleBranches([BASE, branch("fresh", 0), branch("old", 10)], {
      thresholdMs: 0,
    });
    expect(names(findings)).toEqual(["fresh", "old"]);
    expect(findings[0]).toMatchObject({
      name: "fresh",
      ageMs: 0,
      ageDays: 0,
      thresholdMs: 0,
      stalenessRatio: 0,
    });
    expect(findings[1]).toMatchObject({ name: "old", ageMs: 10 * DAY_MS, stalenessRatio: 0 });
  });

  it("never reports the base branch, even when the threshold is zero", () => {
    const findings = detectStaleBranches([branch("main", 0), branch("main-backup", 1)], {
      thresholdMs: 0,
    });
    expect(names(findings)).toEqual(["main-backup"]);
  });

  it("applies default options: 30 day threshold and main as base", () => {
    expect(DEFAULT_STALE_AFTER_MS).toBe(30 * DAY_MS);
    expect(DEFAULT_BASE_BRANCH).toBe("main");
    const findings = detectStaleBranches([BASE, branch("feature/old", 30), branch("feature/new", 29)]);
    expect(names(findings)).toEqual(["feature/old"]);
    expect(findings[0].thresholdMs).toBe(30 * DAY_MS);
  });

  it("floors ageDays to whole days while keeping exact ageMs", () => {
    const findings = detectStaleBranches(
      [{ name: "feature/almost", lastCommitAt: NOW - (45 * DAY_MS - 1) }],
      { thresholdMs: THRESHOLD, now: NOW },
    );
    expect(findings[0].ageMs).toBe(45 * DAY_MS - 1);
    expect(findings[0].ageDays).toBe(44);
  });

  it("accepts ISO-8601 commit timestamps as well as epoch milliseconds", () => {
    const findings = detectStaleBranches(
      [
        { name: "main", lastCommitAt: "2026-06-01T00:00:00.000Z" },
        { name: "feature/iso", lastCommitAt: "2026-03-01T00:00:00.000Z" },
        { name: "feature/epoch", lastCommitAt: Date.UTC(2026, 0, 1) },
      ],
      { thresholdMs: THRESHOLD },
    );
    expect(names(findings)).toEqual(["feature/epoch", "feature/iso"]);
    expect(findings.find((f) => f.name === "feature/iso")).toMatchObject({
      lastCommitAt: Date.UTC(2026, 2, 1),
      now: NOW,
      ageMs: 92 * DAY_MS,
    });
  });

  it("falls back to the most recent branch when the base branch is absent", () => {
    const findings = detectStaleBranches(
      [branch("feature/a", 40), branch("feature/b", 1), branch("feature/c", 50)],
      { thresholdMs: THRESHOLD },
    );
    expect(names(findings)).toEqual(["feature/a", "feature/c"]);
    expect(findings[0].now).toBe(NOW - DAY_MS);
    expect(findings[0].ageMs).toBe(39 * DAY_MS);
  });

  it("returns no findings for an empty branch list", () => {
    expect(detectStaleBranches([])).toEqual([]);
    expect(detectStaleBranches([], { thresholdMs: 0 })).toEqual([]);
  });

  it("returns no findings when every branch is fresh", () => {
    expect(detectStaleBranches([branch("main", 0), branch("feature/a", 1)], { thresholdMs: THRESHOLD })).toEqual([]);
  });

  it("is independent of input order and sorts by code unit", () => {
    const input = [
      branch("b", 40),
      branch("B", 40),
      branch("a", 40),
      branch("main", 0),
      branch("feature/z", 1),
    ];
    const forward = detectStaleBranches(input);
    const reversed = detectStaleBranches([...input].reverse());
    expect(reversed).toEqual(forward);
    expect(names(forward)).toEqual(["B", "a", "b"]);
  });

  it("produces identical output for repeated runs", () => {
    const input = [branch("main", 0), branch("feature/a", 45), branch("feature/b", 60)];
    expect(detectStaleBranches(input)).toEqual(detectStaleBranches(input));
  });

  it("does not mutate its inputs", () => {
    const input: BranchInput[] = [branch("main", 0), branch("feature/old", 45), branch("feature/a", 1)];
    const options = { thresholdMs: THRESHOLD, baseBranch: "main" };
    const inputSnapshot = JSON.parse(JSON.stringify(input));
    const optionsSnapshot = { ...options };
    detectStaleBranches(input, options);
    expect(input).toEqual(inputSnapshot);
    expect(options).toEqual(optionsSnapshot);
  });

  it("rejects duplicate branch names", () => {
    expect(() =>
      detectStaleBranches([branch("main", 0), branch("dup", 1), branch("dup", 50)], {
        thresholdMs: THRESHOLD,
      }),
    ).toThrow(/Duplicate branch "dup"/);
  });

  it("rejects commits after the reference clock", () => {
    expect(() =>
      detectStaleBranches([BASE, { name: "future", lastCommitAt: NOW + 1 }], {
        thresholdMs: THRESHOLD,
      }),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([BASE, branch("future", -5)], { thresholdMs: THRESHOLD }),
    ).toThrow(RangeError);
    // With an explicit now the base timestamp is irrelevant to the clock.
    expect(() =>
      detectStaleBranches([branch("main", 10), { name: "future", lastCommitAt: NOW + 1 }], {
        thresholdMs: THRESHOLD,
        now: NOW,
      }),
    ).toThrow(RangeError);
  });

  it("rejects invalid branch fields", () => {
    expect(() => detectStaleBranches([{ name: "", lastCommitAt: NOW }])).toThrow(TypeError);
    expect(() =>
      detectStaleBranches([{ name: "x", lastCommitAt: Number.NaN }]),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([{ name: "x", lastCommitAt: Number.POSITIVE_INFINITY }]),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([{ name: "x", lastCommitAt: "not-a-date" }]),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([
        { name: "x", lastCommitAt: undefined as unknown as number },
      ]),
    ).toThrow(RangeError);
  });

  it("rejects invalid options", () => {
    expect(() => detectStaleBranches([], { thresholdMs: -1 })).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([], { thresholdMs: Number.NaN }),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([], { thresholdMs: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([], { thresholdMs: "30" as unknown as number }),
    ).toThrow(RangeError);
    expect(() => detectStaleBranches([], { baseBranch: "" })).toThrow(TypeError);
    expect(() =>
      detectStaleBranches([], { baseBranch: 7 as unknown as string }),
    ).toThrow(TypeError);
    expect(() => detectStaleBranches([], { now: Number.NaN })).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([], { now: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
    expect(() =>
      detectStaleBranches([], { now: "2026-06-01" as unknown as number }),
    ).toThrow(RangeError);
  });
});
