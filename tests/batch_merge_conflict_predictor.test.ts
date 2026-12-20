import { describe, expect, it } from "vitest";
import { predictBatchMergeConflicts } from "../src/batch_merge_conflict_predictor.js";

// Builds a `git diff` block modifying `path` with one hunk per [oldStart, oldLines]
// pair; each hunk replaces its old lines with a single new line.
function modify(path: string, ...hunks: Array<[number, number]>): string {
  const body = hunks.flatMap(([start, lines]) => [
    `@@ -${start},${lines} +${start},1 @@`,
    ...Array.from({ length: lines }, (_, k) => `-old ${start + k}`),
    "+new",
  ]);
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...body].join("\n") + "\n";
}

function insertAfter(path: string, line: number): string {
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -${line},0 +${line + 1},1 @@`, "+inserted"].join(
    "\n",
  );
}

function addFile(path: string): string {
  return [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, "@@ -0,0 +1 @@", "+hello"].join(
    "\n",
  );
}

function deleteFile(path: string): string {
  return [`diff --git a/${path} b/${path}`, "deleted file mode 100644", `--- a/${path}`, "+++ /dev/null", "@@ -1 +0,0 @@", "-bye"].join(
    "\n",
  );
}

describe("predictBatchMergeConflicts", () => {
  it("returns an empty prediction for an empty batch", () => {
    expect(predictBatchMergeConflicts([])).toEqual({ conflicts: [], plan: [] });
  });

  it("puts PRs touching disjoint files into a single wave", () => {
    const result = predictBatchMergeConflicts([
      { id: "pr-2", diff: modify("src/b.ts", [3, 1]) },
      { id: "pr-1", diff: modify("src/a.ts", [3, 1]) },
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.plan).toEqual([
      { id: "pr-1", wave: 0, rebaseAfter: [] },
      { id: "pr-2", wave: 0, rebaseAfter: [] },
    ]);
  });

  it("reports a textual conflict with the overlapping base lines", () => {
    const result = predictBatchMergeConflicts([
      { id: "b", diff: modify("src/x.ts", [8, 5]) },
      { id: "a", diff: modify("src/x.ts", [5, 5]) },
    ]);
    expect(result.conflicts).toEqual([
      { a: "a", b: "b", path: "src/x.ts", kind: "textual", overlaps: [{ start: 8, end: 9 }] },
    ]);
    expect(result.plan).toEqual([
      { id: "a", wave: 0, rebaseAfter: [] },
      { id: "b", wave: 1, rebaseAfter: ["a"] },
    ]);
  });

  it("reports a same-file conflict for disjoint hunks in one file", () => {
    const result = predictBatchMergeConflicts([
      { id: "a", diff: modify("src/x.ts", [1, 2]) },
      { id: "b", diff: modify("src/x.ts", [40, 3]) },
    ]);
    expect(result.conflicts).toEqual([{ a: "a", b: "b", path: "src/x.ts", kind: "same_file", overlaps: [] }]);
    expect(result.plan.map(({ id, wave }) => [id, wave])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("treats ranges sharing a single boundary line as textual", () => {
    const result = predictBatchMergeConflicts([
      { id: "a", diff: modify("f.txt", [1, 5]) },
      { id: "b", diff: modify("f.txt", [5, 2]) },
    ]);
    expect(result.conflicts[0]).toMatchObject({ kind: "textual", overlaps: [{ start: 5, end: 5 }] });
  });

  it("anchors pure insertions to the base line they follow", () => {
    const result = predictBatchMergeConflicts([
      { id: "a", diff: insertAfter("f.txt", 10) },
      { id: "b", diff: modify("f.txt", [10, 1]) },
      { id: "c", diff: insertAfter("f.txt", 20) },
    ]);
    expect(result.conflicts).toEqual([
      { a: "a", b: "b", path: "f.txt", kind: "textual", overlaps: [{ start: 10, end: 10 }] },
      { a: "a", b: "c", path: "f.txt", kind: "same_file", overlaps: [] },
      { a: "b", b: "c", path: "f.txt", kind: "same_file", overlaps: [] },
    ]);
  });

  it("treats two PRs adding the same file as a textual conflict", () => {
    const result = predictBatchMergeConflicts([
      { id: "a", diff: addFile("docs/new.md") },
      { id: "b", diff: addFile("docs/new.md") },
    ]);
    expect(result.conflicts).toEqual([{ a: "a", b: "b", path: "docs/new.md", kind: "textual", overlaps: [] }]);
  });

  it("treats a deletion against an edit as textual, overlapping the edited lines", () => {
    const result = predictBatchMergeConflicts([
      { id: "del", diff: deleteFile("old.ts") },
      { id: "edit", diff: modify("old.ts", [4, 2], [12, 1]) },
    ]);
    expect(result.conflicts).toEqual([
      {
        a: "del",
        b: "edit",
        path: "old.ts",
        kind: "textual",
        overlaps: [
          { start: 4, end: 5 },
          { start: 12, end: 12 },
        ],
      },
    ]);
  });

  it("treats hunk-less changes such as binary files as whole-file rewrites", () => {
    const binary = ["diff --git a/logo.png b/logo.png", "index 1111111..2222222 100644", "Binary files differ"].join("\n");
    const result = predictBatchMergeConflicts([
      { id: "a", diff: binary },
      { id: "b", diff: binary },
    ]);
    expect(result.conflicts).toEqual([{ a: "a", b: "b", path: "logo.png", kind: "textual", overlaps: [] }]);
  });

  it("matches a renamed file against edits to its original path", () => {
    const rename = [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 90%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "@@ -3,1 +3,1 @@",
      "-a",
      "+b",
    ].join("\n");
    const result = predictBatchMergeConflicts([
      { id: "rename", diff: rename },
      { id: "edit", diff: modify("src/old.ts", [3, 1]) },
    ]);
    expect(result.conflicts).toEqual([
      { a: "edit", b: "rename", path: "src/old.ts", kind: "textual", overlaps: [{ start: 3, end: 3 }] },
    ]);
  });

  it("reports one conflict per shared file, sorted by path", () => {
    const result = predictBatchMergeConflicts([
      { id: "a", diff: modify("z.ts", [1, 1]) + modify("m.ts", [1, 1]) },
      { id: "b", diff: modify("m.ts", [9, 1]) + modify("z.ts", [1, 1]) },
    ]);
    expect(result.conflicts.map(({ path, kind }) => [path, kind])).toEqual([
      ["m.ts", "same_file"],
      ["z.ts", "textual"],
    ]);
    expect(result.plan.map(({ id, wave }) => [id, wave])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("plans waves so that no two conflicting PRs share a wave", () => {
    // hub conflicts with every spoke; spokes are independent of each other.
    const result = predictBatchMergeConflicts([
      { id: "spoke-1", diff: modify("one.ts", [1, 1]) },
      { id: "spoke-2", diff: modify("two.ts", [1, 1]) },
      { id: "hub", diff: modify("one.ts", [1, 1]) + modify("two.ts", [50, 1]) },
      { id: "solo", diff: modify("solo.ts", [1, 1]) },
    ]);
    expect(result.plan).toEqual([
      { id: "hub", wave: 0, rebaseAfter: [] },
      { id: "solo", wave: 0, rebaseAfter: [] },
      { id: "spoke-1", wave: 1, rebaseAfter: ["hub"] },
      { id: "spoke-2", wave: 1, rebaseAfter: ["hub"] },
    ]);
    const waveOf = new Map(result.plan.map((step) => [step.id, step.wave]));
    for (const { a, b } of result.conflicts) {
      expect(waveOf.get(a)).not.toBe(waveOf.get(b));
    }
  });

  it("separates a fully conflicting triangle into three waves", () => {
    const diff = modify("shared.ts", [1, 1]);
    const result = predictBatchMergeConflicts([
      { id: "c", diff },
      { id: "a", diff },
      { id: "b", diff },
    ]);
    expect(result.conflicts).toHaveLength(3);
    expect(result.plan).toEqual([
      { id: "a", wave: 0, rebaseAfter: [] },
      { id: "b", wave: 1, rebaseAfter: ["a"] },
      { id: "c", wave: 2, rebaseAfter: ["a", "b"] },
    ]);
  });

  it("merges repeated file sections within one PR", () => {
    const repeated = modify("f.ts", [1, 2]) + modify("f.ts", [20, 1]);
    const result = predictBatchMergeConflicts([
      { id: "a", diff: repeated },
      { id: "b", diff: modify("f.ts", [20, 4]) },
    ]);
    expect(result.conflicts).toEqual([
      { a: "a", b: "b", path: "f.ts", kind: "textual", overlaps: [{ start: 20, end: 20 }] },
    ]);
  });

  it("places a PR with an empty diff in the first wave", () => {
    const result = predictBatchMergeConflicts([{ id: "docs-only", diff: "" }]);
    expect(result).toEqual({ conflicts: [], plan: [{ id: "docs-only", wave: 0, rebaseAfter: [] }] });
  });

  it("is independent of input order", () => {
    const batch = [
      { id: "a", diff: modify("x.ts", [1, 3]) },
      { id: "b", diff: modify("x.ts", [2, 1]) + modify("y.ts", [5, 1]) },
      { id: "c", diff: modify("y.ts", [30, 1]) },
      { id: "d", diff: modify("z.ts", [1, 1]) },
    ];
    expect(predictBatchMergeConflicts([...batch].reverse())).toEqual(predictBatchMergeConflicts(batch));
  });

  it("rejects duplicate and empty PR ids", () => {
    expect(() =>
      predictBatchMergeConflicts([
        { id: "a", diff: "" },
        { id: "a", diff: "" },
      ]),
    ).toThrow("Duplicate pull request id: a");
    expect(() => predictBatchMergeConflicts([{ id: "", diff: "" }])).toThrow("must not be empty");
  });

  it("propagates syntax errors from malformed diffs", () => {
    expect(() => predictBatchMergeConflicts([{ id: "a", diff: "@@ -1 +1 @@\n-a\n+b\n" }])).toThrow(SyntaxError);
  });
});
