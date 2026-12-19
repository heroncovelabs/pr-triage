import { describe, expect, it } from "vitest";
import {
  detectSwarmConflicts,
  isLockfile,
  partitionMergeWaves,
  type SwarmBranch,
} from "../src/swarm_conflict_detector.js";

describe("detectSwarmConflicts", () => {
  it("returns no conflicts for an empty batch", () => {
    expect(detectSwarmConflicts([])).toEqual({ conflicts: [], conflictFree: [] });
  });

  it("reports branches writing disjoint files as conflict-free", () => {
    const report = detectSwarmConflicts([
      { id: "b", changes: [{ path: "src/b.ts", hunks: [{ start: 1, end: 5 }] }] },
      { id: "a", changes: [{ path: "src/a.ts", hunks: [{ start: 1, end: 5 }] }] },
    ]);
    expect(report.conflicts).toEqual([]);
    expect(report.conflictFree).toEqual(["a", "b"]);
  });

  it("detects intersecting hunk line ranges with their overlap", () => {
    const report = detectSwarmConflicts([
      { id: "b", changes: [{ path: "src/x.ts", hunks: [{ start: 8, end: 20 }] }] },
      { id: "a", changes: [{ path: "src/x.ts", hunks: [{ start: 1, end: 10 }, { start: 18, end: 30 }] }] },
    ]);
    expect(report.conflicts).toEqual([
      {
        a: "a",
        b: "b",
        path: "src/x.ts",
        kind: "hunk_overlap",
        overlaps: [
          { start: 8, end: 10 },
          { start: 18, end: 20 },
        ],
      },
    ]);
    expect(report.conflictFree).toEqual([]);
  });

  it("treats ranges sharing a single boundary line as overlapping", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "a", changes: [{ path: "f.ts", hunks: [{ start: 1, end: 5 }] }] },
      { id: "b", changes: [{ path: "f.ts", hunks: [{ start: 5, end: 9 }] }] },
    ]);
    expect(conflicts[0]?.kind).toBe("hunk_overlap");
    expect(conflicts[0]?.overlaps).toEqual([{ start: 5, end: 5 }]);
  });

  it("reports same-file writes in disjoint ranges as file_overlap", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "a", changes: [{ path: "f.ts", hunks: [{ start: 1, end: 4 }] }] },
      { id: "b", changes: [{ path: "f.ts", hunks: [{ start: 5, end: 9 }] }] },
    ]);
    expect(conflicts).toEqual([{ a: "a", b: "b", path: "f.ts", kind: "file_overlap", overlaps: [] }]);
  });

  it("treats a change without hunks as a whole-file rewrite", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "a", changes: [{ path: "f.ts" }] },
      { id: "b", changes: [{ path: "f.ts", hunks: [{ start: 40, end: 42 }, { start: 3, end: 3 }] }] },
      { id: "c", changes: [{ path: "f.ts", hunks: [] }] },
    ]);
    expect(conflicts).toEqual([
      {
        a: "a",
        b: "b",
        path: "f.ts",
        kind: "hunk_overlap",
        overlaps: [
          { start: 3, end: 3 },
          { start: 40, end: 42 },
        ],
      },
      { a: "a", b: "c", path: "f.ts", kind: "hunk_overlap", overlaps: [] },
      {
        a: "b",
        b: "c",
        path: "f.ts",
        kind: "hunk_overlap",
        overlaps: [
          { start: 3, end: 3 },
          { start: 40, end: 42 },
        ],
      },
    ]);
  });

  it("flags lockfile collisions regardless of hunk ranges", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "a", changes: [{ path: "package-lock.json", hunks: [{ start: 1, end: 2 }] }] },
      { id: "b", changes: [{ path: "package-lock.json", hunks: [{ start: 900, end: 950 }] }] },
      { id: "c", changes: [{ path: "packages/web/yarn.lock" }] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", path: "package-lock.json", kind: "lockfile", overlaps: [] },
    ]);
  });

  it("normalizes paths before comparing", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "a", changes: [{ path: "./src//x.ts", hunks: [{ start: 1, end: 3 }] }] },
      { id: "b", changes: [{ path: "src\\x.ts", hunks: [{ start: 2, end: 2 }] }] },
      { id: "c", changes: [{ path: "   " }] },
    ]);
    expect(conflicts.map((c) => [c.a, c.b, c.path])).toEqual([["a", "b", "src/x.ts"]]);
  });

  it("merges repeated changes to the same path within one branch", () => {
    const { conflicts } = detectSwarmConflicts([
      {
        id: "a",
        changes: [
          { path: "f.ts", hunks: [{ start: 1, end: 3 }] },
          { path: "f.ts", hunks: [{ start: 10, end: 12 }] },
        ],
      },
      { id: "b", changes: [{ path: "f.ts", hunks: [{ start: 11, end: 11 }] }] },
    ]);
    expect(conflicts[0]?.overlaps).toEqual([{ start: 11, end: 11 }]);
  });

  it("emits one conflict per shared file, sorted by pair and path", () => {
    const { conflicts } = detectSwarmConflicts([
      { id: "c", changes: [{ path: "z.ts" }, { path: "a.ts" }] },
      { id: "a", changes: [{ path: "z.ts" }, { path: "a.ts" }] },
      { id: "b", changes: [{ path: "a.ts" }] },
    ]);
    expect(conflicts.map((c) => `${c.a}-${c.b}:${c.path}`)).toEqual([
      "a-b:a.ts",
      "a-c:a.ts",
      "a-c:z.ts",
      "b-c:a.ts",
    ]);
  });

  it("is independent of input order", () => {
    const branches: SwarmBranch[] = [
      { id: "a", changes: [{ path: "x.ts", hunks: [{ start: 1, end: 9 }] }, { path: "yarn.lock" }] },
      { id: "b", changes: [{ path: "x.ts", hunks: [{ start: 5, end: 6 }] }] },
      { id: "c", changes: [{ path: "yarn.lock" }, { path: "y.ts" }] },
      { id: "d", changes: [{ path: "w.ts" }] },
    ];
    expect(detectSwarmConflicts([...branches].reverse())).toEqual(detectSwarmConflicts(branches));
  });

  it("does not mutate the input hunks", () => {
    const hunks = [
      { start: 9, end: 12 },
      { start: 1, end: 10 },
    ];
    detectSwarmConflicts([
      { id: "a", changes: [{ path: "f.ts", hunks }] },
      { id: "b", changes: [{ path: "f.ts" }] },
    ]);
    expect(hunks).toEqual([
      { start: 9, end: 12 },
      { start: 1, end: 10 },
    ]);
  });

  it("rejects duplicate branch ids", () => {
    expect(() =>
      detectSwarmConflicts([
        { id: "a", changes: [] },
        { id: "a", changes: [] },
      ]),
    ).toThrow("Duplicate branch id: a");
  });

  it.each([
    { start: 0, end: 3 },
    { start: 5, end: 4 },
    { start: 1.5, end: 3 },
    { start: Number.NaN, end: 3 },
  ])("rejects invalid hunk range %o", (range) => {
    expect(() => detectSwarmConflicts([{ id: "a", changes: [{ path: "f.ts", hunks: [range] }] }])).toThrow(
      RangeError,
    );
  });
});

describe("isLockfile", () => {
  it("recognizes lockfiles by basename, case-insensitively", () => {
    expect(isLockfile("package-lock.json")).toBe(true);
    expect(isLockfile("apps/api/pnpm-lock.yaml")).toBe(true);
    expect(isLockfile("crates\\core\\Cargo.lock")).toBe(true);
    expect(isLockfile("go.sum")).toBe(true);
    expect(isLockfile("package.json")).toBe(false);
    expect(isLockfile("docs/yarn.lock.md")).toBe(false);
  });
});

describe("partitionMergeWaves", () => {
  it("returns no waves for an empty batch", () => {
    expect(partitionMergeWaves([])).toEqual([]);
  });

  it("puts conflict-free branches in a single sorted wave", () => {
    expect(
      partitionMergeWaves([
        { id: "c", changes: [{ path: "c.ts" }] },
        { id: "a", changes: [{ path: "a.ts" }] },
        { id: "b", changes: [] },
      ]),
    ).toEqual([["a", "b", "c"]]);
  });

  it("separates every kind of conflict into different waves", () => {
    const waves = partitionMergeWaves([
      { id: "lock-a", changes: [{ path: "yarn.lock" }] },
      { id: "lock-b", changes: [{ path: "yarn.lock" }] },
      { id: "file-a", changes: [{ path: "f.ts", hunks: [{ start: 1, end: 2 }] }] },
      { id: "file-b", changes: [{ path: "f.ts", hunks: [{ start: 50, end: 60 }] }] },
    ]);
    expect(waves).toEqual([
      ["file-a", "lock-a"],
      ["file-b", "lock-b"],
    ]);
  });

  it("schedules the most-conflicted branch first and packs the rest", () => {
    // hub conflicts with a, b and c; a and b also conflict with each other.
    const waves = partitionMergeWaves([
      { id: "a", changes: [{ path: "shared.ts" }, { path: "ab.ts" }] },
      { id: "b", changes: [{ path: "ab.ts" }] },
      { id: "c", changes: [{ path: "c.ts" }] },
      { id: "hub", changes: [{ path: "shared.ts" }, { path: "ab.ts" }, { path: "c.ts" }] },
      { id: "solo", changes: [{ path: "solo.ts" }] },
    ]);
    expect(waves).toEqual([["hub", "solo"], ["a", "c"], ["b"]]);
  });

  it("never places conflicting branches in the same wave", () => {
    const branches: SwarmBranch[] = Array.from({ length: 8 }, (_, i) => ({
      id: `br-${i}`,
      changes: [
        { path: `mod${i % 3}.ts`, hunks: [{ start: i * 10 + 1, end: i * 10 + 15 }] },
        ...(i % 4 === 0 ? [{ path: "pnpm-lock.yaml" }] : []),
      ],
    }));
    const waves = partitionMergeWaves(branches);
    const { conflicts } = detectSwarmConflicts(branches);
    const waveOf = new Map(waves.flatMap((wave, index) => wave.map((id) => [id, index] as const)));
    expect([...waveOf.keys()].sort()).toEqual(branches.map((b) => b.id).sort());
    for (const { a, b } of conflicts) {
      expect(waveOf.get(a)).not.toBe(waveOf.get(b));
    }
  });

  it("is deterministic regardless of input order", () => {
    const branches: SwarmBranch[] = [
      { id: "a", changes: [{ path: "x.ts" }] },
      { id: "b", changes: [{ path: "x.ts" }, { path: "y.ts" }] },
      { id: "c", changes: [{ path: "y.ts" }] },
      { id: "d", changes: [{ path: "z.ts" }] },
    ];
    const expected = partitionMergeWaves(branches);
    expect(expected).toEqual([
      ["b", "d"],
      ["a", "c"],
    ]);
    expect(partitionMergeWaves([...branches].reverse())).toEqual(expected);
    expect(partitionMergeWaves([branches[2], branches[0], branches[3], branches[1]])).toEqual(expected);
  });

  it("propagates validation errors", () => {
    expect(() =>
      partitionMergeWaves([
        { id: "a", changes: [] },
        { id: "a", changes: [] },
      ]),
    ).toThrow("Duplicate branch id: a");
  });
});
