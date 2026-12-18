import { describe, expect, it } from "vitest";
import {
  buildCheckRunAnnotations,
  DEFAULT_MAX_ANNOTATIONS,
  MAX_MESSAGE_LENGTH,
  MAX_TITLE_LENGTH,
  normalizeAnnotationPath,
} from "../src/annotations.js";
import type { AnnotationFailureRecord, CheckRunAnnotation } from "../src/annotations.js";
import type { ParsedFailure } from "../src/parsers.js";

function failure(overrides: Partial<AnnotationFailureRecord> = {}): AnnotationFailureRecord {
  return { category: "code_regression", message: "expected 1 to be 2", file: "src/a.ts", ...overrides };
}

function manyFailures(count: number): AnnotationFailureRecord[] {
  return Array.from({ length: count }, (_, i) => failure({ file: `src/f${String(i).padStart(3, "0")}.ts`, line: 1 }));
}

describe("buildCheckRunAnnotations", () => {
  it("returns an empty list for no failures", () => {
    expect(buildCheckRunAnnotations([])).toEqual([]);
  });

  it("converts a failure into a Checks API annotation", () => {
    expect(buildCheckRunAnnotations([failure({ line: 12, testName: "math > adds" })])).toEqual([
      {
        path: "src/a.ts",
        start_line: 12,
        end_line: 12,
        annotation_level: "failure",
        title: "math > adds",
        message: "expected 1 to be 2",
      },
    ]);
  });

  it("emits keys in a fixed order", () => {
    const [annotation] = buildCheckRunAnnotations([failure({ line: 3 })]);
    expect(Object.keys(annotation)).toEqual(["path", "start_line", "end_line", "annotation_level", "title", "message"]);
  });

  it("maps categories to annotation levels and honours an explicit level", () => {
    const levels = (category: string | null | undefined) =>
      buildCheckRunAnnotations([failure({ category })])[0].annotation_level;
    expect(levels("code_regression")).toBe("failure");
    expect(levels("type_or_lint")).toBe("failure");
    expect(levels("dependency_or_lockfile")).toBe("failure");
    expect(levels("env_flake")).toBe("warning");
    expect(levels("timeout")).toBe("warning");
    expect(levels("made_up")).toBe("warning");
    expect(levels(null)).toBe("warning");
    expect(levels(undefined)).toBe("warning");
    expect(buildCheckRunAnnotations([failure({ level: "notice" })])[0].annotation_level).toBe("notice");
  });

  it("defaults to line 1 when the line is missing or invalid", () => {
    for (const line of [undefined, null, 0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const [annotation] = buildCheckRunAnnotations([failure({ line })]);
      expect([annotation.start_line, annotation.end_line]).toEqual([1, 1]);
    }
  });

  it("uses endLine only when it is valid and not before the start line", () => {
    const span = (line: number, endLine: number | null) => {
      const [annotation] = buildCheckRunAnnotations([failure({ line, endLine })]);
      return [annotation.start_line, annotation.end_line];
    };
    expect(span(4, 9)).toEqual([4, 9]);
    expect(span(4, 4)).toEqual([4, 4]);
    expect(span(4, 2)).toEqual([4, 4]);
    expect(span(4, 0)).toEqual([4, 4]);
    expect(span(4, null)).toEqual([4, 4]);
  });

  it("uses default title and message when they are blank", () => {
    const [annotation] = buildCheckRunAnnotations([failure({ message: "   ", testName: "  " })]);
    expect(annotation.title).toBe("CI failure");
    expect(annotation.message).toBe("CI failure");
  });

  it("trims the title and message", () => {
    const [annotation] = buildCheckRunAnnotations([failure({ message: "  boom\n", testName: "\tcase " })]);
    expect(annotation.title).toBe("case");
    expect(annotation.message).toBe("boom");
  });

  it("truncates overlong titles and messages to the API limits", () => {
    const [annotation] = buildCheckRunAnnotations([
      failure({ testName: "t".repeat(MAX_TITLE_LENGTH + 10), message: "m".repeat(MAX_MESSAGE_LENGTH + 10) }),
    ]);
    expect(annotation.title).toHaveLength(MAX_TITLE_LENGTH);
    expect(annotation.title.endsWith("…")).toBe(true);
    expect(annotation.message).toHaveLength(MAX_MESSAGE_LENGTH);
    expect(annotation.message.endsWith("…")).toBe(true);
  });

  it("does not split a surrogate pair when truncating", () => {
    const testName = "a".repeat(MAX_TITLE_LENGTH - 2) + "😀😀";
    const [annotation] = buildCheckRunAnnotations([failure({ testName })]);
    expect(annotation.title).toBe("a".repeat(MAX_TITLE_LENGTH - 2) + "…");
  });

  it("keeps a title exactly at the limit unchanged", () => {
    const testName = "t".repeat(MAX_TITLE_LENGTH);
    expect(buildCheckRunAnnotations([failure({ testName })])[0].title).toBe(testName);
  });

  it("accepts ParsedFailure records via filePath", () => {
    const parsed: ParsedFailure = {
      runner: "pytest",
      filePath: "tests/test_app.py",
      testName: "test_login",
      message: "AssertionError: assert 1 == 2",
    };
    expect(buildCheckRunAnnotations([parsed])).toEqual([
      {
        path: "tests/test_app.py",
        start_line: 1,
        end_line: 1,
        annotation_level: "warning",
        title: "test_login",
        message: "AssertionError: assert 1 == 2",
      },
    ]);
  });

  it("prefers file over filePath when both are present", () => {
    const [annotation] = buildCheckRunAnnotations([failure({ file: "src/a.ts", filePath: "src/b.ts" })]);
    expect(annotation.path).toBe("src/a.ts");
  });

  it("normalizes paths before emitting them", () => {
    const [annotation] = buildCheckRunAnnotations([failure({ file: " .\\src\\\\nested/./a.ts " })]);
    expect(annotation.path).toBe("src/nested/a.ts");
  });

  it("skips failures without a file or with an unsafe path", () => {
    const skipped = [null, undefined, "", "../secret.ts", "src/../../etc/passwd", "/etc/passwd", "C:\\repo\\a.ts"];
    const input = [...skipped.map((file) => failure({ file, filePath: undefined })), failure({ file: "src/ok.ts" })];
    expect(buildCheckRunAnnotations(input).map((a) => a.path)).toEqual(["src/ok.ts"]);
  });

  it("sorts by level, path, lines, title and message regardless of input order", () => {
    const input = [
      failure({ category: "timeout", file: "src/a.ts", message: "slow" }),
      failure({ file: "src/b.ts", line: 20, message: "b" }),
      failure({ file: "src/b.ts", line: 3, message: "a" }),
      failure({ file: "src/a.ts", line: 9, endLine: 12, message: "span" }),
      failure({ file: "src/a.ts", line: 9, message: "z" }),
      failure({ file: "src/a.ts", line: 9, message: "y" }),
      failure({ file: "src/a.ts", line: 9, message: "x", testName: "named" }),
      failure({ level: "notice", file: "src/0.ts", message: "note" }),
    ];
    const summary = (a: CheckRunAnnotation) =>
      `${a.annotation_level}|${a.path}|${a.start_line}-${a.end_line}|${a.title}|${a.message}`;
    const expected = [
      "failure|src/a.ts|9-9|CI failure|y",
      "failure|src/a.ts|9-9|CI failure|z",
      "failure|src/a.ts|9-9|named|x",
      "failure|src/a.ts|9-12|CI failure|span",
      "failure|src/b.ts|3-3|CI failure|a",
      "failure|src/b.ts|20-20|CI failure|b",
      "warning|src/a.ts|1-1|CI failure|slow",
      "notice|src/0.ts|1-1|CI failure|note",
    ];
    expect(buildCheckRunAnnotations(input).map(summary)).toEqual(expected);
    expect(buildCheckRunAnnotations([...input].reverse()).map(summary)).toEqual(expected);
  });

  it("does not mutate the input", () => {
    const input = [failure({ file: "./src/b.ts", line: 2 }), failure({ file: "src/a.ts" })];
    const snapshot = structuredClone(input);
    buildCheckRunAnnotations(input);
    expect(input).toEqual(snapshot);
  });

  it("returns every annotation when exactly at the limit", () => {
    const annotations = buildCheckRunAnnotations(manyFailures(DEFAULT_MAX_ANNOTATIONS));
    expect(annotations).toHaveLength(DEFAULT_MAX_ANNOTATIONS);
    expect(annotations.some((a) => a.annotation_level === "notice")).toBe(false);
  });

  it("truncates to the default limit of 50 with a trailing notice", () => {
    const annotations = buildCheckRunAnnotations(manyFailures(60));
    expect(DEFAULT_MAX_ANNOTATIONS).toBe(50);
    expect(annotations).toHaveLength(50);
    expect(annotations[48].path).toBe("src/f048.ts");
    expect(annotations[49]).toEqual({
      path: "src/f049.ts",
      start_line: 1,
      end_line: 1,
      annotation_level: "notice",
      title: "Annotations truncated",
      message: "11 more annotations were omitted; showing 49 of 60.",
    });
  });

  it("honours a custom maxAnnotations", () => {
    const annotations = buildCheckRunAnnotations(manyFailures(3), { maxAnnotations: 2 });
    expect(annotations.map((a) => a.path)).toEqual(["src/f000.ts", "src/f001.ts"]);
    expect(annotations[1].annotation_level).toBe("notice");
    expect(annotations[1].message).toBe("2 more annotations were omitted; showing 1 of 3.");
  });

  it("returns only the notice when maxAnnotations is 1", () => {
    const annotations = buildCheckRunAnnotations(manyFailures(5), { maxAnnotations: 1 });
    expect(annotations).toHaveLength(1);
    expect(annotations[0].annotation_level).toBe("notice");
    expect(annotations[0].message).toBe("5 more annotations were omitted; showing 0 of 5.");
  });

  it("keeps the most severe annotations when truncating", () => {
    const input = [
      failure({ category: "env_flake", file: "src/a.ts" }),
      failure({ category: "env_flake", file: "src/b.ts" }),
      failure({ category: "type_or_lint", file: "src/z.ts" }),
    ];
    const annotations = buildCheckRunAnnotations(input, { maxAnnotations: 2 });
    expect(annotations.map((a) => [a.annotation_level, a.path])).toEqual([
      ["failure", "src/z.ts"],
      ["notice", "src/a.ts"],
    ]);
  });

  it("counts only annotatable failures toward the limit", () => {
    const input = [...manyFailures(2), failure({ file: "/abs/a.ts" }), failure({ file: null })];
    const annotations = buildCheckRunAnnotations(input, { maxAnnotations: 2 });
    expect(annotations.map((a) => a.annotation_level)).toEqual(["failure", "failure"]);
  });

  it("rejects invalid maxAnnotations values", () => {
    for (const maxAnnotations of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildCheckRunAnnotations([], { maxAnnotations })).toThrow(RangeError);
    }
  });
});

describe("normalizeAnnotationPath", () => {
  it("keeps clean relative paths unchanged, including special characters", () => {
    expect(normalizeAnnotationPath("src/annotations.ts")).toBe("src/annotations.ts");
    expect(normalizeAnnotationPath("src/my file#1.ts")).toBe("src/my file#1.ts");
  });

  it("normalizes separators, dot segments, duplicate slashes and whitespace", () => {
    expect(normalizeAnnotationPath("./src//nested/./a.ts")).toBe("src/nested/a.ts");
    expect(normalizeAnnotationPath("src\\win\\b.ts")).toBe("src/win/b.ts");
    expect(normalizeAnnotationPath("  tests/a.test.ts  ")).toBe("tests/a.test.ts");
  });

  it("rejects empty values, traversal, absolute paths, schemes and control characters", () => {
    for (const path of [
      null,
      undefined,
      "",
      "   ",
      ".",
      "./",
      "..",
      "../a.ts",
      "src/../a.ts",
      "src\\..\\..\\a.ts",
      "/abs/a.ts",
      "\\\\server\\share\\a.ts",
      "C:/repo/a.ts",
      "c:a.ts",
      "https://example.com/a.ts",
      "file:///etc/passwd",
      "src/a\u0000.ts",
      "src/a\n.ts",
      "src/a\u007f.ts",
    ]) {
      expect(normalizeAnnotationPath(path)).toBeNull();
    }
  });
});
