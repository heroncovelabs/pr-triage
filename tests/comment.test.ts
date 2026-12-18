import { describe, expect, it } from "vitest";
import {
  COMMENT_MARKER,
  findExistingTriageComment,
  formatPrComment,
  GITHUB_COMMENT_MAX_LENGTH,
} from "../src/comment.js";
import { renderTriageMarkdown } from "../src/render.js";
import type { TriageFinding, TriageReport } from "../src/render.js";

function finding(overrides: Partial<TriageFinding> & Pick<TriageFinding, "id">): TriageFinding {
  return {
    category: "code_regression",
    summary: "Something failed",
    confidence: 0.5,
    ...overrides,
  };
}

const REPORT: TriageReport = {
  repo: "acme/widgets",
  prNumber: 7,
  findings: [
    finding({ id: "t1", category: "timeout", file: "src/slow.ts", line: 9 }),
    finding({ id: "c1", category: "code_regression", file: "src/a.ts", line: 3, confidence: 0.9 }),
    finding({ id: "d1", category: "dependency_or_lockfile" }),
  ],
};

function manyFindings(count: number, summaryLength: number): TriageReport {
  const findings: TriageFinding[] = [];
  for (let i = 0; i < count; i++) {
    const id = `f${String(i).padStart(5, "0")}`;
    findings.push(finding({ id, category: i % 2 === 0 ? "alpha" : "beta", summary: "x".repeat(summaryLength) }));
  }
  return { findings };
}

function rowIds(body: string): string[] {
  return body
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| ID") && !line.startsWith("| ---"))
    .map((line) => line.split(" | ")[0].slice(2));
}

describe("COMMENT_MARKER", () => {
  it("is a hidden HTML comment", () => {
    expect(COMMENT_MARKER).toMatch(/^<!--.*-->$/);
  });
});

describe("formatPrComment", () => {
  it("prefixes the rendered markdown with the marker on its own line", () => {
    const body = formatPrComment(REPORT);
    expect(body).toBe(`${COMMENT_MARKER}\n${renderTriageMarkdown(REPORT)}`);
    expect(body.split("\n")[0]).toBe(COMMENT_MARKER);
    expect(body.split(COMMENT_MARKER)).toHaveLength(2);
  });

  it("renders an all-clear comment for an empty report", () => {
    expect(formatPrComment({ findings: [] })).toBe(
      `${COMMENT_MARKER}\n## PR Triage Summary\n\n✅ All clear: no findings to report.\n`,
    );
  });

  it("keeps section ordering stable regardless of input finding order", () => {
    const reversed: TriageReport = { ...REPORT, findings: [...REPORT.findings].reverse() };
    const body = formatPrComment(REPORT);
    expect(formatPrComment(reversed)).toBe(body);
    const headings = body.split("\n").filter((line) => line.startsWith("### "));
    expect(headings).toEqual([
      "### code\\_regression (1)",
      "### dependency\\_or\\_lockfile (1)",
      "### timeout (1)",
    ]);
  });

  it("passes maxFindings through to the renderer", () => {
    const body = formatPrComment(REPORT, { maxFindings: 1 });
    expect(rowIds(body)).toEqual(["c1"]);
    expect(body).toContain("_2 more findings not shown (showing 1 of 3)._");
  });

  it("rejects an invalid maxFindings", () => {
    expect(() => formatPrComment(REPORT, { maxFindings: -1 })).toThrow(RangeError);
  });

  it("defaults the size limit to GitHub's 65536 characters", () => {
    expect(GITHUB_COMMENT_MAX_LENGTH).toBe(65536);
    const report = manyFindings(2000, 100);
    expect(renderTriageMarkdown(report).length).toBeGreaterThan(GITHUB_COMMENT_MAX_LENGTH);
    const body = formatPrComment(report);
    expect(body.length).toBeLessThanOrEqual(GITHUB_COMMENT_MAX_LENGTH);
    expect(body.startsWith(`${COMMENT_MARKER}\n`)).toBe(true);
    expect(body).toMatch(/_\d+ more findings not shown \(showing \d+ of 2000\)\._\n$/);
  });

  it("keeps the highest-ranked findings when truncating, and is deterministic", () => {
    const report = manyFindings(50, 40);
    const maxLength = 2000;
    const body = formatPrComment(report, { maxLength });
    expect(body.length).toBeLessThanOrEqual(maxLength);
    expect(formatPrComment({ findings: [...report.findings].reverse() }, { maxLength })).toBe(body);

    const shown = rowIds(body);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(rowIds(formatPrComment(report)).slice(0, shown.length));
    // Showing one more finding would exceed the limit.
    expect(formatPrComment(report, { maxFindings: shown.length + 1 }).length).toBeGreaterThan(maxLength);
  });

  it("truncates exactly at the limit when the full body is one character too long", () => {
    const full = formatPrComment(REPORT);
    expect(formatPrComment(REPORT, { maxLength: full.length })).toBe(full);
    const shorter = formatPrComment(REPORT, { maxLength: full.length - 1 });
    expect(shorter.length).toBeLessThan(full.length);
    expect(shorter).toContain("not shown");
  });

  it("hard-cuts with a notice when even the header exceeds the limit", () => {
    const report: TriageReport = { repo: "r".repeat(500), findings: [finding({ id: "a" })] };
    const body = formatPrComment(report, { maxLength: 200 });
    expect(body.length).toBeLessThanOrEqual(200);
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body.endsWith("_Comment truncated to fit GitHub's size limit._\n")).toBe(true);
  });

  it("does not split a surrogate pair when hard-cutting", () => {
    const report: TriageReport = { repo: "😀".repeat(200), findings: [] };
    for (const maxLength of [150, 151]) {
      const body = formatPrComment(report, { maxLength });
      expect(body.length).toBeLessThanOrEqual(maxLength);
      expect(body).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    }
  });

  it("rejects a maxLength too small to hold the marker and notice", () => {
    expect(() => formatPrComment(REPORT, { maxLength: 10 })).toThrow(RangeError);
    expect(() => formatPrComment(REPORT, { maxLength: 1000.5 })).toThrow(RangeError);
  });
});

describe("findExistingTriageComment", () => {
  it("returns null when there are no comments", () => {
    expect(findExistingTriageComment([])).toBeNull();
  });

  it("returns null when no comment carries the marker", () => {
    expect(findExistingTriageComment([{ id: 1, body: "LGTM" }, { id: 2, body: null }, { id: 3 }])).toBeNull();
  });

  it("finds a comment produced by formatPrComment", () => {
    const body = formatPrComment(REPORT);
    expect(findExistingTriageComment([{ id: 1, body: "first!" }, { id: 2, body }])).toEqual({ id: 2, body });
  });

  it("supports string ids and leading whitespace", () => {
    const body = `\n  ${COMMENT_MARKER}\nold`;
    expect(findExistingTriageComment([{ id: "IC_abc", body }])).toEqual({ id: "IC_abc", body });
  });

  it("returns the first match in input order", () => {
    const comments = [
      { id: 5, body: `${COMMENT_MARKER}\nolder` },
      { id: 9, body: `${COMMENT_MARKER}\nnewer` },
    ];
    expect(findExistingTriageComment(comments)?.id).toBe(5);
  });

  it("ignores comments that only quote the marker", () => {
    const quoted = { id: 1, body: `> ${COMMENT_MARKER}\n> old summary\n\nWhy did this fail?` };
    expect(findExistingTriageComment([quoted])).toBeNull();
  });
});
