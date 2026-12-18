import { describe, expect, it } from "vitest";
import { isTestPath, parseUnifiedDiffStats } from "../src/diff_stats.js";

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
  "@@ -10,2 +11,1 @@",
  "-old();",
  " keep();",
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

describe("parseUnifiedDiffStats", () => {
  it("counts added and deleted lines per file across multiple hunks", () => {
    expect(parseUnifiedDiffStats(gitDiff)).toEqual({
      files: [
        {
          path: "src/b.ts",
          oldPath: null,
          status: "modified",
          added: 2,
          deleted: 2,
          binary: false,
          isTest: false,
        },
        {
          path: "tests/b.test.ts",
          oldPath: null,
          status: "added",
          added: 2,
          deleted: 0,
          binary: false,
          isTest: true,
        },
      ],
      totals: { files: 2, added: 4, deleted: 2, binaryFiles: 0 },
      tests: {
        testFiles: 1,
        sourceFiles: 1,
        testLines: 2,
        sourceLines: 4,
        fileRatio: 0.5,
        lineRatio: 0.3333,
      },
    });
  });

  it("detects deleted files", () => {
    const diff = [
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "index 4444444..0000000",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-line one",
      "-line two",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff).files).toEqual([
      { path: "src/gone.ts", oldPath: null, status: "deleted", added: 0, deleted: 2, binary: false, isTest: false },
    ]);
  });

  it("detects renames with and without content changes", () => {
    const diff = [
      "diff --git a/src/old name.ts b/src/new name.ts",
      "similarity index 100%",
      "rename from src/old name.ts",
      "rename to src/new name.ts",
      "diff --git a/lib/x.ts b/lib/y.ts",
      "similarity index 80%",
      "rename from lib/x.ts",
      "rename to lib/y.ts",
      "--- a/lib/x.ts",
      "+++ b/lib/y.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff).files).toEqual([
      { path: "lib/y.ts", oldPath: "lib/x.ts", status: "renamed", added: 1, deleted: 1, binary: false, isTest: false },
      {
        path: "src/new name.ts",
        oldPath: "src/old name.ts",
        status: "renamed",
        added: 0,
        deleted: 0,
        binary: false,
        isTest: false,
      },
    ]);
  });

  it("detects binary patches in both git forms", () => {
    const diff = [
      "diff --git a/assets/logo.png b/assets/logo.png",
      "index 5555555..6666666 100644",
      "Binary files a/assets/logo.png and b/assets/logo.png differ",
      "diff --git a/assets/icon.bin b/assets/icon.bin",
      "new file mode 100644",
      "index 0000000..7777777",
      "GIT binary patch",
      "literal 4",
      "LcmZQzWMT#Y01f~L",
      "",
      "literal 0",
      "HcmV?d00001",
      "",
    ].join("\n");

    const summary = parseUnifiedDiffStats(diff);
    expect(summary.files).toEqual([
      { path: "assets/icon.bin", oldPath: null, status: "added", added: 0, deleted: 0, binary: true, isTest: false },
      { path: "assets/logo.png", oldPath: null, status: "modified", added: 0, deleted: 0, binary: true, isTest: false },
    ]);
    expect(summary.totals).toEqual({ files: 2, added: 0, deleted: 0, binaryFiles: 2 });
    expect(summary.tests.lineRatio).toBe(0);
  });

  it("parses plain diff -u output with timestamps and binary notices", () => {
    const diff = [
      "--- old/app.py\t2026-01-01 00:00:00.000000000 +0000",
      "+++ new/app.py\t2026-01-02 00:00:00.000000000 +0000",
      "@@ -1,2 +1,2 @@",
      "-print('a')",
      "+print('b')",
      " pass",
      "Binary files old/data.bin and new/data.bin differ",
      "--- old/test_app.py",
      "+++ new/test_app.py",
      "@@ -1 +1,2 @@",
      " import app",
      "+assert app",
    ].join("\n");

    const summary = parseUnifiedDiffStats(diff);
    expect(summary.files.map((f) => [f.path, f.oldPath, f.status, f.added, f.deleted, f.binary, f.isTest])).toEqual([
      ["new/app.py", null, "modified", 1, 1, false, false],
      ["new/data.bin", null, "modified", 0, 0, true, false],
      ["new/test_app.py", null, "modified", 1, 0, false, true],
    ]);
  });

  it("counts content lines that look like file markers inside hunks", () => {
    const diff = [
      "diff --git a/notes.md b/notes.md",
      "--- a/notes.md",
      "+++ b/notes.md",
      "@@ -1,2 +1,2 @@",
      "--- removed heading rule",
      "+++ added heading rule",
      " ",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff).files[0]).toMatchObject({ path: "notes.md", added: 1, deleted: 1 });
  });

  it("ignores no-newline markers and treats blank hunk lines as context", () => {
    const diff = [
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,3 +1,3 @@",
      " first",
      "",
      "-last",
      "\\ No newline at end of file",
      "+last",
      "\\ No newline at end of file",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff).files).toEqual([
      { path: "a.txt", oldPath: null, status: "modified", added: 1, deleted: 1, binary: false, isTest: false },
    ]);
  });

  it("handles CRLF line endings and mode-only changes", () => {
    const diff = [
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\r\n");

    expect(parseUnifiedDiffStats(diff).files.map((f) => [f.path, f.status, f.added, f.deleted])).toEqual([
      ["run.sh", "modified", 0, 0],
      ["x.ts", "modified", 1, 1],
    ]);
  });

  it("unquotes git-quoted paths", () => {
    const diff = [
      'diff --git "a/dir/say \\"hi\\".ts" "b/dir/say \\"hi\\".ts"',
      '--- "a/dir/say \\"hi\\".ts"',
      '+++ "b/dir/say \\"hi\\".ts"',
      "@@ -1 +1 @@",
      "-x",
      "+y",
    ].join("\n");

    expect(parseUnifiedDiffStats(diff).files[0]).toMatchObject({ path: 'dir/say "hi".ts', status: "modified" });
  });

  it("returns an empty summary for empty or header-only input", () => {
    const empty = {
      files: [],
      totals: { files: 0, added: 0, deleted: 0, binaryFiles: 0 },
      tests: { testFiles: 0, sourceFiles: 0, testLines: 0, sourceLines: 0, fileRatio: 0, lineRatio: 0 },
    };
    expect(parseUnifiedDiffStats("")).toEqual(empty);
    expect(parseUnifiedDiffStats("commit abc\nAuthor: someone\n\n    message\n")).toEqual(empty);
  });

  it("computes test ratios with four-decimal rounding", () => {
    const diff = ["src/a.ts", "src/b.ts", "src/__tests__/a.ts"]
      .map((path) => `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-x\n+y`)
      .join("\n");

    expect(parseUnifiedDiffStats(diff).tests).toEqual({
      testFiles: 1,
      sourceFiles: 2,
      testLines: 2,
      sourceLines: 4,
      fileRatio: 0.3333,
      lineRatio: 0.3333,
    });
  });

  it("is deterministic regardless of file order in the diff", () => {
    const blocks = gitDiff.split(/(?=^diff --git )/m);
    const reordered = [...blocks].reverse().map((b) => (b.endsWith("\n") ? b : `${b}\n`)).join("");

    expect(parseUnifiedDiffStats(reordered)).toEqual(parseUnifiedDiffStats(gitDiff));
    expect(parseUnifiedDiffStats(gitDiff)).toEqual(parseUnifiedDiffStats(gitDiff));
  });

  it("rejects hunks outside of a file", () => {
    expect(() => parseUnifiedDiffStats("@@ -1 +1 @@\n-a\n+b")).toThrow("Hunk outside of a file on line 1");
  });

  it("rejects hunk lines that exceed the header counts", () => {
    const diff = "--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n+a\n+b";
    expect(() => parseUnifiedDiffStats(diff)).toThrow("Hunk line exceeds header counts on line 5");
  });

  it("rejects unexpected lines and truncation inside a hunk", () => {
    expect(() => parseUnifiedDiffStats("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\ngarbage")).toThrow(
      'Unexpected line inside hunk on line 5: "garbage"',
    );
    expect(() => parseUnifiedDiffStats("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n")).toThrow(
      "Unexpected end of diff inside hunk on line 4",
    );
  });
});

describe("isTestPath", () => {
  it("recognises common test file conventions", () => {
    for (const path of [
      "tests/smoke.ts",
      "pkg/test/util.go",
      "src/__tests__/a.ts",
      "spec/models/user_spec.rb",
      "src/a.test.ts",
      "src/a.spec.tsx",
      "pkg/server_test.go",
      "test_app.py",
      "src/main/java/FooTest.java",
      "Foo.Tests.cs",
    ]) {
      expect(isTestPath(path), path).toBe(true);
    }
  });

  it("does not flag ordinary source files", () => {
    for (const path of ["src/index.ts", "src/latest.ts", "src/contest.py", "testing/tool.ts", "README.md", "Testimony.java"]) {
      expect(isTestPath(path), path).toBe(false);
    }
  });
});
