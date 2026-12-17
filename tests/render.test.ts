import { describe, expect, it } from "vitest";
import { renderTriageJson, renderTriageMarkdown } from "../src/render.js";
import type { TriageFinding, TriageReport } from "../src/render.js";

function finding(overrides: Partial<TriageFinding> & Pick<TriageFinding, "id">): TriageFinding {
  return {
    category: "code_regression",
    summary: "Something failed",
    confidence: 0.5,
    ...overrides,
  };
}

const GROUPED: TriageReport = {
  repo: "acme/widgets",
  prNumber: 42,
  commitSha: "0123456789abcdef",
  findings: [
    finding({ id: "t1", category: "timeout", file: "src/slow.ts", line: 9, confidence: 0.4 }),
    finding({ id: "c1", category: "code_regression", file: "src/a.ts", line: 3, confidence: 0.6 }),
    finding({ id: "c2", category: "code_regression", file: "src/b.ts", confidence: 0.9 }),
    finding({ id: "d1", category: "dependency_or_lockfile", relatedFiles: ["package.json", "package-lock.json"] }),
  ],
};

function tableRows(markdown: string): string[] {
  return markdown.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| ID") && !line.startsWith("| ---"));
}

describe("renderTriageMarkdown", () => {
  it("renders an all-clear message for an empty report", () => {
    const markdown = renderTriageMarkdown({ findings: [] });
    expect(markdown).toBe("## PR Triage Summary\n\n✅ All clear: no findings to report.\n");
    expect(markdown).not.toContain("|");
  });

  it("includes repo, PR number and short SHA in the header", () => {
    const markdown = renderTriageMarkdown({ ...GROUPED, findings: [] });
    expect(markdown).toContain("acme/widgets #42 @ 0123456");
    expect(markdown).not.toContain("0123456789abcdef");
  });

  it("groups findings by category in alphabetical order", () => {
    const markdown = renderTriageMarkdown(GROUPED);
    const headings = markdown.split("\n").filter((line) => line.startsWith("### "));
    expect(headings).toEqual([
      "### code\\_regression (2)",
      "### dependency\\_or\\_lockfile (1)",
      "### timeout (1)",
    ]);
    expect(markdown).toContain("**4 findings** across 3 categories.");
    expect(tableRows(markdown).map((row) => row.split(" | ")[0])).toEqual(["| c2", "| c1", "| d1", "| t1"]);
  });

  it("renders location, confidence and related files", () => {
    const markdown = renderTriageMarkdown(GROUPED);
    expect(markdown).toContain("| c1 | src/a.ts:3 | 60% | Something failed | - |");
    expect(markdown).toContain("| c2 | src/b.ts | 90% |");
    expect(markdown).toContain("| d1 | - | 50% | Something failed | package.json, package-lock.json |");
  });

  it("is deterministic regardless of input order", () => {
    const reversed = { ...GROUPED, findings: [...GROUPED.findings].reverse() };
    expect(renderTriageMarkdown(reversed)).toBe(renderTriageMarkdown(GROUPED));
  });

  it("escapes pipes, newlines and Markdown metacharacters in table cells", () => {
    const markdown = renderTriageMarkdown({
      findings: [
        finding({
          id: "x|1",
          file: "src/a|b.ts",
          line: 7,
          summary: "expected a | b\r\nto be <c>\nbut got \\| *bold*",
          relatedFiles: ["dir|x.ts"],
        }),
      ],
    });
    const rows = tableRows(markdown);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toBe(
      "| x\\|1 | src/a\\|b.ts:7 | 50% | expected a \\| b<br>to be \\<c\\><br>but got \\\\\\| \\*bold\\* | dir\\|x.ts |",
    );
    // Every unescaped pipe is a column delimiter: 5 columns => 6 delimiters.
    expect(rows[0].match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(6);
  });

  it("caps displayed findings and adds an overflow note", () => {
    const markdown = renderTriageMarkdown(GROUPED, { maxFindings: 2 });
    expect(tableRows(markdown).map((row) => row.split(" | ")[0])).toEqual(["| c2", "| c1"]);
    expect(markdown).not.toContain("### timeout");
    expect(markdown).toContain("**4 findings** across 3 categories.");
    expect(markdown.trimEnd().endsWith("_2 more findings not shown (showing 2 of 4)._")).toBe(true);
  });

  it("omits the overflow note when findings fit within the cap", () => {
    expect(renderTriageMarkdown(GROUPED, { maxFindings: 4 })).not.toContain("not shown");
  });

  it("supports a cap of zero", () => {
    const markdown = renderTriageMarkdown(GROUPED, { maxFindings: 0 });
    expect(tableRows(markdown)).toEqual([]);
    expect(markdown).toContain("_4 more findings not shown (showing 0 of 4)._");
  });

  it("rejects an invalid cap", () => {
    expect(() => renderTriageMarkdown(GROUPED, { maxFindings: -1 })).toThrow(RangeError);
    expect(() => renderTriageMarkdown(GROUPED, { maxFindings: 1.5 })).toThrow(RangeError);
  });
});

describe("renderTriageJson", () => {
  it("produces valid JSON with sorted findings", () => {
    const parsed = JSON.parse(renderTriageJson(GROUPED)) as TriageReport;
    expect(parsed.repo).toBe("acme/widgets");
    expect(parsed.prNumber).toBe(42);
    expect(parsed.commitSha).toBe("0123456789abcdef");
    expect(parsed.findings.map((f) => f.id)).toEqual(["c2", "c1", "d1", "t1"]);
    expect(parsed.findings[2].relatedFiles).toEqual(["package.json", "package-lock.json"]);
  });

  it("is deterministic and omits absent optional fields", () => {
    const reversed = { ...GROUPED, findings: [...GROUPED.findings].reverse() };
    expect(renderTriageJson(reversed)).toBe(renderTriageJson(GROUPED));
    const json = renderTriageJson({ findings: [finding({ id: "a" })] });
    expect(JSON.parse(json)).toEqual({
      findings: [{ id: "a", category: "code_regression", summary: "Something failed", confidence: 0.5 }],
    });
  });

  it("round-trips special characters and handles empty reports", () => {
    const summary = 'pipe | quote " newline\n<tag>';
    const parsed = JSON.parse(renderTriageJson({ findings: [finding({ id: "s", summary })] })) as TriageReport;
    expect(parsed.findings[0].summary).toBe(summary);
    expect(JSON.parse(renderTriageJson({ findings: [] }))).toEqual({ findings: [] });
  });
});
