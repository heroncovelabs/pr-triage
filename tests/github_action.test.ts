import { describe, expect, it } from "vitest";
import { COMMENT_MARKER } from "../src/comment.js";
import { buildGithubActionOutputs } from "../src/github_action.js";
import type { GithubActionFailure, GithubActionPipelineResult } from "../src/github_action.js";
import type { SarifLog } from "../src/sarif.js";

function failure(overrides: Partial<GithubActionFailure> = {}): GithubActionFailure {
  return {
    category: "code_regression",
    message: "expected 1 to be 2",
    file: "tests/a.test.ts",
    line: 5,
    testName: "adds",
    confidence: 0.9,
    ...overrides,
  };
}

function pipeline(overrides: Partial<GithubActionPipelineResult> = {}): GithubActionPipelineResult {
  return { failures: [], ecosystem: "vitest", ...overrides };
}

function sarif(json: string): SarifLog {
  return JSON.parse(json) as SarifLog;
}

describe("buildGithubActionOutputs", () => {
  it("produces every artifact for a single failure", () => {
    const outputs = buildGithubActionOutputs(
      pipeline({
        failures: [failure()],
        suggestedVerifyCommand: "npx vitest run tests/a.test.ts",
        repo: "octo/repo",
        prNumber: 7,
        commitSha: "0123456789abcdef",
        toolVersion: "1.2.3",
      }),
    );

    expect(outputs.annotations).toEqual([
      {
        path: "tests/a.test.ts",
        start_line: 5,
        end_line: 5,
        annotation_level: "failure",
        title: "adds",
        message: "expected 1 to be 2",
      },
    ]);

    expect(outputs.stepSummary).toBe(
      [
        "## PR Triage",
        "",
        "**1 failure** (vitest)",
        "",
        "| Location | Test | Summary |",
        "| --- | --- | --- |",
        "| tests/a.test.ts:5 | adds | expected 1 to be 2 |",
        "",
        "Verify locally:",
        "",
        "```sh",
        "npx vitest run tests/a.test.ts",
        "```",
        "",
      ].join("\n"),
    );

    expect(outputs.prComment.startsWith(`${COMMENT_MARKER}\n## PR Triage Summary`)).toBe(true);
    expect(outputs.prComment).toContain("octo/repo #7 @ 0123456");
    expect(outputs.prComment).toContain("### code\\_regression (1)");
    expect(outputs.prComment).toContain("| F1 | tests/a.test.ts:5 | 90% | adds: expected 1 to be 2 | - |");

    const log = sarif(outputs.sarifJson);
    expect(outputs.sarifJson.endsWith("\n")).toBe(true);
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0].tool.driver.version).toBe("1.2.3");
    expect(log.runs[0].results).toEqual([
      {
        ruleId: "code_regression",
        ruleIndex: 0,
        level: "error",
        message: { text: "adds: expected 1 to be 2" },
        locations: [
          { physicalLocation: { artifactLocation: { uri: "tests/a.test.ts" }, region: { startLine: 5 } } },
        ],
      },
    ]);

    expect(outputs.exitCode).toBe(1);
  });

  it("reports an all-clear result with exit code 0 when there are no failures", () => {
    const outputs = buildGithubActionOutputs(pipeline());

    expect(outputs.annotations).toEqual([]);
    expect(outputs.stepSummary).toBe("## PR Triage\n\n✅ No failures found.\n");
    expect(outputs.prComment).toBe(`${COMMENT_MARKER}\n## PR Triage Summary\n\n✅ All clear: no findings to report.\n`);
    const log = sarif(outputs.sarifJson);
    expect(log.runs[0].results).toEqual([]);
    expect(log.runs[0].tool.driver).not.toHaveProperty("version");
    expect(outputs.exitCode).toBe(0);
  });

  it("is independent of input order, including comment finding IDs", () => {
    const failures = [
      failure({ file: "src/z.ts", line: 3, testName: "z", category: "type_or_lint" }),
      failure({ file: "src/a.ts", line: 9, testName: "a9" }),
      failure({ file: "src/a.ts", line: 2, testName: "a2", category: "env_flake" }),
    ];
    const forward = buildGithubActionOutputs(pipeline({ failures }));
    const reversed = buildGithubActionOutputs(pipeline({ failures: [...failures].reverse() }));

    expect(reversed).toEqual(forward);
    expect(forward.prComment).toContain("| F1 | src/a.ts:2 |");
    expect(forward.prComment).toContain("| F2 | src/a.ts:9 |");
    expect(forward.prComment).toContain("| F3 | src/z.ts:3 |");
  });

  it("does not mutate the pipeline result", () => {
    const failures = [failure({ file: "b.ts" }), failure({ file: "a.ts" })];
    const input = pipeline({ failures });
    const snapshot = structuredClone(input);
    buildGithubActionOutputs(input);
    expect(input).toEqual(snapshot);
    expect(input.failures).toBe(failures);
  });

  it("keeps failures without a safe path out of annotations but in the other artifacts", () => {
    const outputs = buildGithubActionOutputs(
      pipeline({
        failures: [
          failure({ file: null, testName: "no file" }),
          failure({ file: "../outside.ts", testName: "traversal" }),
          failure({ file: "/etc/passwd", testName: "absolute" }),
        ],
      }),
    );

    expect(outputs.annotations).toEqual([]);
    expect(outputs.stepSummary).toContain("**3 failures** (vitest)");
    expect(outputs.stepSummary).toContain("| - | no file | expected 1 to be 2 |");
    expect(outputs.prComment).toContain("**3 findings**");
    const results = sarif(outputs.sarifJson).runs[0].results;
    expect(results).toHaveLength(3);
    expect(results.every((result) => result.locations === undefined)).toBe(true);
    expect(outputs.exitCode).toBe(1);
  });

  it("accepts filePath as an alias of file", () => {
    const outputs = buildGithubActionOutputs(
      pipeline({ failures: [failure({ file: undefined, filePath: "tests/alias.test.ts", line: 4 })] }),
    );
    expect(outputs.annotations[0].path).toBe("tests/alias.test.ts");
    expect(outputs.stepSummary).toContain("| tests/alias.test.ts:4 |");
    expect(outputs.prComment).toContain("| F1 | tests/alias.test.ts:4 |");
    expect(outputs.sarifJson).toContain('"uri": "tests/alias.test.ts"');
  });

  it("falls back to defaults for missing category, message, line, and confidence", () => {
    const outputs = buildGithubActionOutputs(
      pipeline({
        ecosystem: undefined,
        failures: [{ message: "   ", file: "src/x.ts", line: 0 }],
      }),
    );

    expect(outputs.annotations).toEqual([
      {
        path: "src/x.ts",
        start_line: 1,
        end_line: 1,
        annotation_level: "warning",
        title: "CI failure",
        message: "CI failure",
      },
    ]);
    expect(outputs.stepSummary).toContain("**1 failure** (unknown)");
    expect(outputs.stepSummary).toContain("| src/x.ts | - | CI failure |");
    expect(outputs.prComment).toContain("### unclassified (1)");
    expect(outputs.prComment).toContain("| F1 | src/x.ts | n/a | CI failure | - |");
    const [result] = sarif(outputs.sarifJson).runs[0].results;
    expect(result.ruleId).toBe("unclassified");
    expect(result.level).toBe("warning");
    expect(result.locations).toEqual([{ physicalLocation: { artifactLocation: { uri: "src/x.ts" } } }]);
  });

  it("maps environmental categories to warnings", () => {
    const outputs = buildGithubActionOutputs(pipeline({ failures: [failure({ category: "timeout" })] }));
    expect(outputs.annotations[0].annotation_level).toBe("warning");
    expect(sarif(outputs.sarifJson).runs[0].results[0].level).toBe("warning");
  });

  describe("exit code", () => {
    const warningOnly = pipeline({ failures: [failure({ category: "env_flake" })] });
    const withError = pipeline({ failures: [failure({ category: "env_flake" }), failure({ file: "b.ts" })] });

    it("fails on any failure by default", () => {
      expect(buildGithubActionOutputs(warningOnly).exitCode).toBe(1);
    });

    it("fails only on error-level failures with failOn: error", () => {
      expect(buildGithubActionOutputs(warningOnly, { failOn: "error" }).exitCode).toBe(0);
      expect(buildGithubActionOutputs(withError, { failOn: "error" }).exitCode).toBe(1);
    });

    it("never fails with failOn: never", () => {
      expect(buildGithubActionOutputs(withError, { failOn: "never" }).exitCode).toBe(0);
    });
  });

  it("caps annotations and appends a truncation notice", () => {
    const failures = Array.from({ length: 5 }, (_, i) => failure({ line: i + 1 }));
    const { annotations } = buildGithubActionOutputs(pipeline({ failures }), { maxAnnotations: 3 });

    expect(annotations).toHaveLength(3);
    expect(annotations.slice(0, 2).map((annotation) => annotation.start_line)).toEqual([1, 2]);
    expect(annotations[2]).toMatchObject({
      annotation_level: "notice",
      title: "Annotations truncated",
      message: "3 more annotations were omitted; showing 2 of 5.",
    });
  });

  it("keeps the PR comment within maxCommentLength", () => {
    const failures = Array.from({ length: 40 }, (_, i) => failure({ line: i + 1, message: "x".repeat(100) }));
    const { prComment } = buildGithubActionOutputs(pipeline({ failures }), { maxCommentLength: 1000 });

    expect(prComment.length).toBeLessThanOrEqual(1000);
    expect(prComment.startsWith(COMMENT_MARKER)).toBe(true);
    expect(prComment).toContain("**40 findings**");
  });

  it("escapes Markdown in the step summary and PR comment", () => {
    const outputs = buildGithubActionOutputs(
      pipeline({ failures: [failure({ testName: "a|b", message: "line1\nline2 <b>" })] }),
    );
    expect(outputs.stepSummary).toContain("| a\\|b | line1<br>line2 \\<b\\> |");
    expect(outputs.prComment).toContain("a\\|b: line1<br>line2 \\<b\\>");
  });

  it("propagates invalid option errors", () => {
    expect(() => buildGithubActionOutputs(pipeline(), { maxAnnotations: 0 })).toThrow(RangeError);
    expect(() => buildGithubActionOutputs(pipeline(), { maxCommentLength: 1 })).toThrow(RangeError);
  });

  it("rejects input without a failures array", () => {
    expect(() => buildGithubActionOutputs(null as unknown as GithubActionPipelineResult)).toThrow(TypeError);
    expect(() => buildGithubActionOutputs({} as GithubActionPipelineResult)).toThrow(
      "pipelineResult must be an object with a failures array",
    );
  });
});
