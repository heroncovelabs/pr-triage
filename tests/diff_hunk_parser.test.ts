import { describe, expect, it } from "vitest";
import { isChangedLine, parseDiffHunks } from "../src/diff_hunk_parser.js";

const gitDiff = [
  "diff --git a/src/b.ts b/src/b.ts",
  "index 1111111..2222222 100644",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1,3 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  " export { a };",
  "@@ -10,3 +11,1 @@ function tail() {",
  "-old();",
  " keep();",
  "-gone();",
  "diff --git a/tests/b.test.ts b/tests/b.test.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/tests/b.test.ts",
  "@@ -0,0 +1,2 @@",
  "+it('works', () => {});",
  "+it('still works', () => {});",
  "",
].join("\n");

describe("parseDiffHunks", () => {
  it("extracts hunks and changed line ranges per file", () => {
    const files = parseDiffHunks(gitDiff);
    expect(files).toEqual([
      {
        path: "src/b.ts",
        oldPath: "src/b.ts",
        deleted: false,
        hunks: [
          { oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, section: "" },
          { oldStart: 10, oldLines: 3, newStart: 11, newLines: 1, section: "function tail() {" },
        ],
        addedRanges: [{ start: 2, end: 3 }],
        deletedRanges: [
          { start: 2, end: 2 },
          { start: 10, end: 10 },
          { start: 12, end: 12 },
        ],
      },
      {
        path: "tests/b.test.ts",
        oldPath: null,
        deleted: false,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, section: "" }],
        addedRanges: [{ start: 1, end: 2 }],
        deletedRanges: [],
      },
    ]);
  });

  it("returns an empty list for empty input", () => {
    expect(parseDiffHunks("")).toEqual([]);
  });

  it("is deterministic for identical input", () => {
    expect(parseDiffHunks(gitDiff)).toEqual(parseDiffHunks(gitDiff));
  });

  it("handles CRLF line endings", () => {
    expect(parseDiffHunks(gitDiff.replace(/\n/g, "\r\n"))).toEqual(parseDiffHunks(gitDiff));
  });

  it("defaults omitted hunk counts to one", () => {
    const diff = ["--- a/x.txt", "+++ b/x.txt", "@@ -5 +5 @@", "-a", "+b"].join("\n");
    const [file] = parseDiffHunks(diff);
    expect(file.hunks).toEqual([{ oldStart: 5, oldLines: 1, newStart: 5, newLines: 1, section: "" }]);
    expect(file.addedRanges).toEqual([{ start: 5, end: 5 }]);
    expect(file.deletedRanges).toEqual([{ start: 5, end: 5 }]);
  });

  it("splits non-contiguous additions into separate ranges", () => {
    const diff = ["--- a/x", "+++ b/x", "@@ -1,3 +1,6 @@", "+a", " k1", "+b", "+c", " k2", " k3"].join("\n");
    expect(parseDiffHunks(diff)[0].addedRanges).toEqual([
      { start: 1, end: 1 },
      { start: 3, end: 4 },
    ]);
  });

  it("treats content lines starting with --- or +++ as hunk content", () => {
    const diff = ["--- a/notes.md", "+++ b/notes.md", "@@ -1,1 +1,1 @@", "---- old rule", "+++++ new rule"].join("\n");
    const files = parseDiffHunks(diff);
    expect(files).toHaveLength(1);
    expect(files[0].addedRanges).toEqual([{ start: 1, end: 1 }]);
    expect(files[0].deletedRanges).toEqual([{ start: 1, end: 1 }]);
  });

  it("ignores no-newline markers", () => {
    const diff = [
      "--- a/x",
      "+++ b/x",
      "@@ -1 +1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiffHunks(diff)[0].addedRanges).toEqual([{ start: 1, end: 1 }]);
  });

  it("reports deleted files with old-side ranges only", () => {
    const diff = [
      "diff --git a/old.ts b/old.ts",
      "deleted file mode 100644",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
    ].join("\n");
    expect(parseDiffHunks(diff)).toEqual([
      {
        path: "old.ts",
        oldPath: "old.ts",
        deleted: true,
        hunks: [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, section: "" }],
        addedRanges: [],
        deletedRanges: [{ start: 1, end: 2 }],
      },
    ]);
  });

  it("tracks renames, including pure renames without hunks", () => {
    const diff = [
      "diff --git a/src/old name.ts b/src/new name.ts",
      "similarity index 100%",
      "rename from src/old name.ts",
      "rename to src/new name.ts",
      "diff --git a/lib/a.ts b/lib/c.ts",
      "similarity index 90%",
      "rename from lib/a.ts",
      "rename to lib/c.ts",
      "--- a/lib/a.ts",
      "+++ b/lib/c.ts",
      "@@ -4,1 +4,1 @@",
      "-x",
      "+y",
    ].join("\n");
    const files = parseDiffHunks(diff);
    expect(files.map((f) => [f.oldPath, f.path])).toEqual([
      ["src/old name.ts", "src/new name.ts"],
      ["lib/a.ts", "lib/c.ts"],
    ]);
    expect(files[0].hunks).toEqual([]);
    expect(files[1].addedRanges).toEqual([{ start: 4, end: 4 }]);
  });

  it("includes binary files without ranges", () => {
    const diff = [
      "diff --git a/img.png b/img.png",
      "index 1111111..2222222 100644",
      "Binary files a/img.png and b/img.png differ",
    ].join("\n");
    expect(parseDiffHunks(diff)).toEqual([
      { path: "img.png", oldPath: "img.png", deleted: false, hunks: [], addedRanges: [], deletedRanges: [] },
    ]);
  });

  it("parses plain diff -u output with timestamps and quoted paths", () => {
    const diff = [
      "--- a/one.txt\t2024-01-01 00:00:00.000000000 +0000",
      "+++ b/one.txt\t2024-01-02 00:00:00.000000000 +0000",
      "@@ -1 +1,2 @@",
      " same",
      "+more",
      '--- "a/two \\"q\\".txt"',
      '+++ "b/two \\"q\\".txt"',
      "@@ -3,0 +4 @@",
      "+tail",
    ].join("\n");
    const files = parseDiffHunks(diff);
    expect(files.map((f) => f.path)).toEqual(["one.txt", 'two "q".txt']);
    expect(files[0].addedRanges).toEqual([{ start: 2, end: 2 }]);
    expect(files[1].addedRanges).toEqual([{ start: 4, end: 4 }]);
  });

  it("treats empty lines inside a hunk as context", () => {
    const diff = ["--- a/x", "+++ b/x", "@@ -1,2 +1,3 @@", "", "+mid", " end"].join("\n");
    expect(parseDiffHunks(diff)[0].addedRanges).toEqual([{ start: 2, end: 2 }]);
  });

  it("throws on a hunk outside of a file", () => {
    expect(() => parseDiffHunks("@@ -1 +1 @@\n-a\n+b")).toThrow(/Hunk outside of a file on line 1/);
  });

  it("throws on hunk lines exceeding header counts", () => {
    const diff = ["--- a/x", "+++ b/x", "@@ -1,1 +1,1 @@", "+a", "+b"].join("\n");
    expect(() => parseDiffHunks(diff)).toThrow(/exceeds header counts on line 5/);
  });

  it("throws on unexpected lines inside a hunk", () => {
    const diff = ["--- a/x", "+++ b/x", "@@ -1,2 +1,2 @@", "?bad"].join("\n");
    expect(() => parseDiffHunks(diff)).toThrow(/Unexpected line inside hunk on line 4/);
  });

  it("throws on a diff ending inside a hunk", () => {
    const diff = ["--- a/x", "+++ b/x", "@@ -1,3 +1,3 @@", " a"].join("\n");
    expect(() => parseDiffHunks(diff)).toThrow(/Unexpected end of diff inside hunk/);
  });

  it("throws on a file without any path", () => {
    expect(() => parseDiffHunks("--- /dev/null\n+++ /dev/null")).toThrow(SyntaxError);
  });
});

describe("isChangedLine", () => {
  const files = parseDiffHunks(gitDiff);

  it("matches added lines in post-change numbering", () => {
    expect(isChangedLine(files, "src/b.ts", 2)).toBe(true);
    expect(isChangedLine(files, "src/b.ts", 3)).toBe(true);
    expect(isChangedLine(files, "tests/b.test.ts", 1)).toBe(true);
  });

  it("rejects context lines, unknown files and out-of-range lines", () => {
    expect(isChangedLine(files, "src/b.ts", 1)).toBe(false);
    expect(isChangedLine(files, "src/b.ts", 12)).toBe(false);
    expect(isChangedLine(files, "src/missing.ts", 2)).toBe(false);
    expect(isChangedLine([], "src/b.ts", 2)).toBe(false);
  });
});
