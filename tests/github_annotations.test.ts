import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_PER_LEVEL,
  emitWorkflowAnnotations,
  escapeWorkflowData,
  escapeWorkflowProperty,
} from "../src/github_annotations.js";
import type { WorkflowAnnotationFailure } from "../src/github_annotations.js";
import type { ParsedFailure } from "../src/parsers.js";

function failure(overrides: Partial<WorkflowAnnotationFailure> = {}): WorkflowAnnotationFailure {
  return { category: "code_regression", message: "expected 1 to be 2", file: "src/a.ts", ...overrides };
}

function manyFailures(count: number, category = "code_regression"): WorkflowAnnotationFailure[] {
  return Array.from({ length: count }, (_, i) =>
    failure({ category, file: `src/f${String(i).padStart(3, "0")}.ts`, line: 1 }),
  );
}

describe("escaping", () => {
  it("escapes %, CR and LF in data", () => {
    expect(escapeWorkflowData("100%\r\ndone")).toBe("100%25%0D%0Adone");
  });

  it("additionally escapes : and , in properties", () => {
    expect(escapeWorkflowProperty("a:b,c%\n")).toBe("a%3Ab%2Cc%25%0A");
  });

  it("escapes % before other sequences so output is not double-decoded", () => {
    expect(escapeWorkflowData("%0A")).toBe("%250A");
  });
});

describe("emitWorkflowAnnotations", () => {
  it("returns no lines for no failures", () => {
    expect(emitWorkflowAnnotations([])).toEqual([]);
  });

  it("emits an error command with file, line and title", () => {
    expect(emitWorkflowAnnotations([failure({ line: 12, testName: "math > adds" })])).toEqual([
      "::error file=src/a.ts,line=12,title=math > adds::expected 1 to be 2",
    ]);
  });

  it("maps categories to levels and honours an explicit level", () => {
    const level = (overrides: Partial<WorkflowAnnotationFailure>) =>
      emitWorkflowAnnotations([failure(overrides)])[0].split(" ")[0];
    expect(level({ category: "code_regression" })).toBe("::error");
    expect(level({ category: "type_or_lint" })).toBe("::error");
    expect(level({ category: "dependency_or_lockfile" })).toBe("::error");
    expect(level({ category: "env_flake" })).toBe("::warning");
    expect(level({ category: "timeout" })).toBe("::warning");
    expect(level({ category: "made_up" })).toBe("::warning");
    expect(level({ category: null })).toBe("::warning");
    expect(level({ category: undefined })).toBe("::warning");
    expect(level({ category: "env_flake", level: "error" })).toBe("::error");
    expect(level({ category: "code_regression", level: "warning" })).toBe("::warning");
  });

  it("omits the line property when the line is missing or invalid", () => {
    for (const line of [undefined, null, 0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(emitWorkflowAnnotations([failure({ line })])).toEqual(["::error file=src/a.ts::expected 1 to be 2"]);
    }
  });

  it("emits endLine only when it extends past a valid line", () => {
    expect(emitWorkflowAnnotations([failure({ line: 3, endLine: 7 })])).toEqual([
      "::error file=src/a.ts,line=3,endLine=7::expected 1 to be 2",
    ]);
    for (const endLine of [3, 2, 0, 4.5, null]) {
      expect(emitWorkflowAnnotations([failure({ line: 3, endLine })])).toEqual([
        "::error file=src/a.ts,line=3::expected 1 to be 2",
      ]);
    }
    expect(emitWorkflowAnnotations([failure({ endLine: 7 })])).toEqual(["::error file=src/a.ts::expected 1 to be 2"]);
  });

  it("accepts filePath as an alias so parsed failures can be passed directly", () => {
    const parsed: ParsedFailure = {
      runner: "vitest",
      filePath: "tests/x.test.ts",
      testName: "suite > case",
      message: "boom",
    };
    expect(emitWorkflowAnnotations([parsed])).toEqual(["::warning file=tests/x.test.ts,title=suite > case::boom"]);
  });

  it("prefers file over filePath", () => {
    expect(emitWorkflowAnnotations([failure({ file: "src/a.ts", filePath: "src/b.ts" })])[0]).toContain(
      "file=src/a.ts",
    );
  });

  it("skips failures without a safe repository-relative path", () => {
    const unsafe = [undefined, null, "", "   ", "/etc/passwd", "../outside.ts", "C:/x.ts", "https://x/y.ts", "a\u0000b"];
    expect(emitWorkflowAnnotations(unsafe.map((file) => failure({ file })))).toEqual([]);
  });

  it("normalizes paths", () => {
    expect(emitWorkflowAnnotations([failure({ file: " ./src\\dir//a.ts " })])).toEqual([
      "::error file=src/dir/a.ts::expected 1 to be 2",
    ]);
  });

  it("trims the message and title and falls back to a default message", () => {
    expect(emitWorkflowAnnotations([failure({ message: "   ", testName: "  " })])).toEqual([
      "::error file=src/a.ts::CI failure",
    ]);
    expect(emitWorkflowAnnotations([failure({ message: "  boom  ", testName: " t " })])).toEqual([
      "::error file=src/a.ts,title=t::boom",
    ]);
  });

  it("escapes hostile values so they cannot inject another command", () => {
    const [line] = emitWorkflowAnnotations([
      failure({
        file: "src/a,b:c.ts",
        testName: "t,line=99::x",
        message: "50% done\n::error file=evil.ts::pwned\r",
      }),
    ]);
    expect(line).toBe(
      "::error file=src/a%2Cb%3Ac.ts,title=t%2Cline=99%3A%3Ax::50%25 done%0A::error file=evil.ts::pwned",
    );
    expect(line.split("\n")).toHaveLength(1);
  });

  it("orders errors before warnings, then by file, line, title and message", () => {
    const failures = [
      failure({ category: "env_flake", file: "a.ts", line: 1 }),
      failure({ file: "b.ts", line: 2, message: "z" }),
      failure({ file: "b.ts", line: 2, message: "a" }),
      failure({ file: "b.ts", line: 10 }),
      failure({ file: "b.ts" }),
      failure({ file: "a.ts", line: 5, testName: "y" }),
      failure({ file: "a.ts", line: 5, testName: "x" }),
      failure({ file: "B.ts", line: 1 }),
    ];
    expect(emitWorkflowAnnotations(failures)).toEqual([
      "::error file=B.ts,line=1::expected 1 to be 2",
      "::error file=a.ts,line=5,title=x::expected 1 to be 2",
      "::error file=a.ts,line=5,title=y::expected 1 to be 2",
      "::error file=b.ts,line=2::a",
      "::error file=b.ts,line=2::z",
      "::error file=b.ts,line=10::expected 1 to be 2",
      "::error file=b.ts::expected 1 to be 2",
      "::warning file=a.ts,line=1::expected 1 to be 2",
    ]);
  });

  it("is independent of input order and does not mutate the input", () => {
    const failures = [
      failure({ file: "c.ts", line: 3 }),
      failure({ category: "timeout", file: "a.ts", line: 1 }),
      failure({ file: "b.ts", line: 2 }),
    ];
    const snapshot = structuredClone(failures);
    const forward = emitWorkflowAnnotations(failures);
    expect(emitWorkflowAnnotations([...failures].reverse())).toEqual(forward);
    expect(failures).toEqual(snapshot);
  });

  it("caps each level at the default of 10 and appends a notice", () => {
    const lines = emitWorkflowAnnotations([...manyFailures(12), ...manyFailures(11, "env_flake")]);
    expect(DEFAULT_MAX_PER_LEVEL).toBe(10);
    expect(lines).toHaveLength(21);
    expect(lines.slice(0, 10).every((line) => line.startsWith("::error "))).toBe(true);
    expect(lines.slice(10, 20).every((line) => line.startsWith("::warning "))).toBe(true);
    expect(lines[0]).toBe("::error file=src/f000.ts,line=1::expected 1 to be 2");
    expect(lines[9]).toBe("::error file=src/f009.ts,line=1::expected 1 to be 2");
    expect(lines[20]).toBe("::notice::Annotations truncated: omitted 2 error, 1 warning annotation(s).");
  });

  it("only mentions levels that were truncated", () => {
    const lines = emitWorkflowAnnotations([...manyFailures(3), ...manyFailures(1, "timeout")], { maxPerLevel: 2 });
    expect(lines).toEqual([
      "::error file=src/f000.ts,line=1::expected 1 to be 2",
      "::error file=src/f001.ts,line=1::expected 1 to be 2",
      "::warning file=src/f000.ts,line=1::expected 1 to be 2",
      "::notice::Annotations truncated: omitted 1 error annotation(s).",
    ]);
  });

  it("does not append a notice when exactly at the cap", () => {
    const lines = emitWorkflowAnnotations(manyFailures(3), { maxPerLevel: 3 });
    expect(lines).toHaveLength(3);
    expect(lines.some((line) => line.startsWith("::notice"))).toBe(false);
  });

  it("does not count skipped failures towards the cap", () => {
    const lines = emitWorkflowAnnotations([failure({ file: "/abs.ts" }), ...manyFailures(2)], { maxPerLevel: 2 });
    expect(lines).toHaveLength(2);
  });

  it("rejects an invalid maxPerLevel", () => {
    for (const maxPerLevel of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => emitWorkflowAnnotations([], { maxPerLevel })).toThrow(RangeError);
    }
  });
});
