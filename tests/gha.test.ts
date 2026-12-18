import { describe, expect, it } from "vitest";
import { formatGhaWorkflowCommands, renderGhaStepSummary } from "../src/gha.js";
import type { GhaFailureRecord } from "../src/gha.js";
import type { FailureFinding, TriageReport } from "../src/types.js";

function failure(overrides: Partial<GhaFailureRecord> = {}): GhaFailureRecord {
  return { category: "code_regression", message: "expected 1 to be 2", ...overrides };
}

function command(overrides: Partial<GhaFailureRecord> = {}): string {
  return formatGhaWorkflowCommands([failure(overrides)])[0];
}

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 5,
    testName: "adds",
    summary: "expected 1 to be 2",
    ...overrides,
  };
}

function report(overrides: Partial<TriageReport> = {}): TriageReport {
  return {
    schemaVersion: "0.1",
    ecosystem: "vitest",
    findings: [],
    suggestedVerifyCommand: null,
    ...overrides,
  };
}

describe("formatGhaWorkflowCommands", () => {
  it("returns an empty list for no failures", () => {
    expect(formatGhaWorkflowCommands([])).toEqual([]);
  });

  it("formats an error with file, line and title", () => {
    expect(command({ file: "src/a.ts", line: 12, testName: "adds numbers" })).toBe(
      "::error file=src/a.ts,line=12,title=adds numbers::expected 1 to be 2",
    );
  });

  it("emits a bare command when there are no properties", () => {
    expect(command()).toBe("::error::expected 1 to be 2");
  });

  it("maps change-caused categories to errors and the rest to warnings", () => {
    const levels = formatGhaWorkflowCommands(
      ["code_regression", "type_or_lint", "dependency_or_lockfile", "env_flake", "timeout", "unclassified", "bogus", null, undefined].map(
        (category) => failure({ category }),
      ),
    ).map((line) => line.slice(2, line.indexOf("::", 2)));
    expect(levels).toEqual([
      "error",
      "error",
      "error",
      "warning",
      "warning",
      "warning",
      "warning",
      "warning",
      "warning",
    ]);
  });

  it("lets an explicit level override the category", () => {
    expect(command({ level: "warning" })).toBe("::warning::expected 1 to be 2");
    expect(command({ category: "timeout", level: "error" })).toBe("::error::expected 1 to be 2");
  });

  it("escapes %, CR and LF in the message but leaves : and , intact", () => {
    expect(command({ message: "100% done\r\nnext: a, b\rend\nx" })).toBe(
      "::error::100%25 done%0D%0Anext: a, b%0Dend%0Ax",
    );
  });

  it("escapes %, CR, LF, : and , in property values", () => {
    expect(command({ file: "C:/a,b%.ts", testName: "a:b,c\r\nd%" })).toBe(
      "::error file=C%3A/a%2Cb%25.ts,title=a%3Ab%2Cc%0D%0Ad%25::expected 1 to be 2",
    );
  });

  it("escapes % before other sequences so they are not double-encoded", () => {
    expect(command({ message: "%0A", testName: "%3A" })).toBe("::error title=%253A::%250A");
  });

  it("prevents a message from injecting a second workflow command", () => {
    const [line] = formatGhaWorkflowCommands([failure({ message: "boom\n::error::injected" })]);
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toBe("::error::boom%0A::error::injected");
  });

  it("accepts filePath as an alias of file, preferring file", () => {
    expect(command({ filePath: "src/b.ts", line: 3 })).toBe("::error file=src/b.ts,line=3::expected 1 to be 2");
    expect(command({ file: "src/a.ts", filePath: "src/b.ts" })).toBe("::error file=src/a.ts::expected 1 to be 2");
  });

  it("omits invalid lines and lines without a file", () => {
    for (const line of [0, -1, 1.5, Number.NaN, null, undefined]) {
      expect(command({ file: "src/a.ts", line })).toBe("::error file=src/a.ts::expected 1 to be 2");
    }
    expect(command({ line: 7 })).toBe("::error::expected 1 to be 2");
  });

  it("trims values and drops blank file and title", () => {
    expect(command({ file: "  ", testName: " \n", message: "  boom  " })).toBe("::error::boom");
    expect(command({ file: " src/a.ts ", testName: " t " })).toBe("::error file=src/a.ts,title=t::expected 1 to be 2");
  });

  it("falls back to a default message when the message is blank", () => {
    expect(command({ message: "   " })).toBe("::error::CI failure");
  });

  it("preserves input order and is deterministic", () => {
    const failures = [failure({ message: "b" }), failure({ message: "a", category: "timeout" })];
    const first = formatGhaWorkflowCommands(failures);
    expect(first).toEqual(["::error::b", "::warning::a"]);
    expect(formatGhaWorkflowCommands(failures)).toEqual(first);
  });
});

describe("renderGhaStepSummary", () => {
  it("renders an all-clear summary for an empty report", () => {
    expect(renderGhaStepSummary(report())).toBe("## PR Triage\n\n✅ No failures found.\n");
  });

  it("renders a table of findings in report order", () => {
    const summary = renderGhaStepSummary(
      report({
        findings: [finding(), finding({ file: "tests/b.test.ts", line: null, testName: null, summary: "boom" })],
      }),
    );
    expect(summary).toBe(
      [
        "## PR Triage",
        "",
        "**2 failures** (vitest)",
        "",
        "| Location | Test | Summary |",
        "| --- | --- | --- |",
        "| tests/a.test.ts:5 | adds | expected 1 to be 2 |",
        "| tests/b.test.ts | - | boom |",
        "",
      ].join("\n"),
    );
  });

  it("uses the singular for one failure", () => {
    expect(renderGhaStepSummary(report({ findings: [finding()] }))).toContain("**1 failure** (vitest)");
  });

  it("shows a dash when a finding has no file", () => {
    const summary = renderGhaStepSummary(report({ findings: [finding({ file: null, line: 3 })] }));
    expect(summary).toContain("| - | adds | expected 1 to be 2 |");
  });

  it("escapes table metacharacters and line breaks in cells", () => {
    const summary = renderGhaStepSummary(
      report({
        findings: [finding({ file: "a|b_c.ts", line: 2, testName: "<b>*x*</b>", summary: "x | y\r\nz `q`" })],
      }),
    );
    expect(summary).toContain("| a\\|b\\_c.ts:2 | \\<b\\>\\*x\\*\\</b\\> | x \\| y<br>z \\`q\\` |");
    const rows = summary.split("\n").filter((line) => line.startsWith("| "));
    expect(rows).toHaveLength(3);
  });

  it("appends the suggested verify command in a code block", () => {
    const summary = renderGhaStepSummary(
      report({ findings: [finding()], suggestedVerifyCommand: "npx vitest run tests/a.test.ts" }),
    );
    expect(summary.endsWith("\n\nVerify locally:\n\n```sh\nnpx vitest run tests/a.test.ts\n```\n")).toBe(true);
  });

  it("lengthens the fence when the command contains backticks", () => {
    const summary = renderGhaStepSummary(report({ suggestedVerifyCommand: "echo ```hi````" }));
    expect(summary).toContain("\n`````sh\necho ```hi````\n`````\n");
  });

  it("omits a blank verify command", () => {
    expect(renderGhaStepSummary(report({ suggestedVerifyCommand: "  " }))).toBe(
      "## PR Triage\n\n✅ No failures found.\n",
    );
  });

  it("is deterministic for the same report", () => {
    const input = report({ findings: [finding(), finding({ line: 9 })], suggestedVerifyCommand: "npm test" });
    expect(renderGhaStepSummary(input)).toBe(renderGhaStepSummary(input));
  });
});
