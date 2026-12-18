import { describe, expect, it } from "vitest";
import { buildTriageReport } from "../src/index.js";
import {
  findPriorComment,
  isStickyComment,
  MAX_SUMMARY_LINES,
  renderPrComment,
  STICKY_MARKER,
  SUMMARY_FINDING_LIMIT,
} from "../src/pr_comment_renderer.js";
import type { FailureFinding, TriageReport } from "../src/types.js";

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 5,
    testName: "adds",
    summary: "Expected 1 to be 2",
    ...overrides,
  };
}

function manyFindings(count: number): TriageReport {
  const findings = Array.from({ length: count }, (_, i) =>
    finding({ file: `tests/f${String(i).padStart(2, "0")}.test.ts`, testName: `t${i}`, summary: `fail ${i}` }),
  );
  return buildTriageReport(findings, "npx vitest run");
}

function summaryLines(body: string): string[] {
  return body.slice(0, body.indexOf("\n\n<details>")).split("\n");
}

function detailsBlock(body: string): string {
  return body.slice(body.indexOf("<details>"));
}

describe("STICKY_MARKER", () => {
  it("is the versioned hidden HTML marker", () => {
    expect(STICKY_MARKER).toBe("<!-- pr-triage:v1 -->");
  });
});

describe("renderPrComment", () => {
  it("renders a summary and a collapsible details block", () => {
    const report = buildTriageReport(
      [finding(), finding({ file: "tests/b.test.ts", line: 10, testName: "b", summary: "boom" })],
      "npx vitest run tests/a.test.ts tests/b.test.ts",
    );
    expect(renderPrComment(report)).toBe(
      [
        STICKY_MARKER,
        "### PR triage: 2 failures (vitest)",
        "- `tests/a.test.ts:5` **adds**: Expected 1 to be 2",
        "- `tests/b.test.ts:10` **b**: boom",
        "",
        "Verify locally: `npx vitest run tests/a.test.ts tests/b.test.ts`",
        "",
        "<details>",
        "<summary>All findings (2)</summary>",
        "",
        "- `tests/a.test.ts:5` **adds**: Expected 1 to be 2",
        "- `tests/b.test.ts:10` **b**: boom",
        "",
        "</details>",
        "",
      ].join("\n"),
    );
  });

  it("uses the singular noun for a single finding", () => {
    const body = renderPrComment(buildTriageReport([finding()]));
    expect(body.split("\n")[1]).toBe("### PR triage: 1 failure (vitest)");
  });

  it("renders an all-clear comment without details for an empty report", () => {
    expect(renderPrComment(buildTriageReport([]))).toBe(
      `${STICKY_MARKER}\n### PR triage: all clear\n\nNo failures found.\n`,
    );
  });

  it("starts with the marker exactly once", () => {
    const body = renderPrComment(manyFindings(3));
    expect(body.startsWith(`${STICKY_MARKER}\n`)).toBe(true);
    expect(body.split(STICKY_MARKER)).toHaveLength(2);
  });

  it("caps the summary at the line limit and lists every finding in details", () => {
    const body = renderPrComment(manyFindings(25));
    const lines = summaryLines(body);
    expect(lines.length).toBeLessThanOrEqual(MAX_SUMMARY_LINES);
    expect(lines.filter((line) => line.startsWith("- `"))).toHaveLength(SUMMARY_FINDING_LIMIT);
    expect(lines).toContain(`- …and ${25 - SUMMARY_FINDING_LIMIT} more`);
    expect(detailsBlock(body)).toContain("<summary>All findings (25)</summary>");
    expect(detailsBlock(body).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(25);
  });

  it("stays within the line limit for every finding count", () => {
    for (let count = 1; count <= 12; count++) {
      expect(summaryLines(renderPrComment(manyFindings(count))).length).toBeLessThanOrEqual(MAX_SUMMARY_LINES);
    }
  });

  it("omits the 'more' line when all findings fit in the summary", () => {
    const body = renderPrComment(manyFindings(SUMMARY_FINDING_LIMIT));
    expect(body).not.toContain("…and");
  });

  it("omits the verify line when there is no command", () => {
    expect(renderPrComment(buildTriageReport([finding()], null))).not.toContain("Verify locally");
    expect(renderPrComment(buildTriageReport([finding()], "   "))).not.toContain("Verify locally");
  });

  it("handles findings without file, line, or test name", () => {
    const body = renderPrComment(
      buildTriageReport([
        finding({ file: null, line: null, testName: null, summary: "tsc crashed" }),
        finding({ file: "src/x.ts", line: null, testName: "  ", summary: "" }),
      ]),
    );
    const lines = summaryLines(body);
    expect(lines).toContain("- tsc crashed");
    expect(lines).toContain("- `src/x.ts`: _(no summary)_");
  });

  it("collapses multi-line summaries onto one line", () => {
    const body = renderPrComment(buildTriageReport([finding({ summary: "Expected 1\n  to be 2\r\n" })]));
    expect(summaryLines(body)).toContain("- `tests/a.test.ts:5` **adds**: Expected 1 to be 2");
  });

  it("escapes HTML so findings cannot break the details block or forge the marker", () => {
    const body = renderPrComment(
      buildTriageReport([finding({ testName: "<b>x</b>", summary: `</details> ${STICKY_MARKER} a & b` })]),
    );
    expect(body.split(STICKY_MARKER)).toHaveLength(2);
    expect(body.split("</details>")).toHaveLength(2);
    expect(body).toContain("**&lt;b&gt;x&lt;/b&gt;**: &lt;/details&gt; &lt;!-- pr-triage:v1 --&gt; a &amp; b");
  });

  it("widens the code-span fence when the path contains backticks", () => {
    const body = renderPrComment(buildTriageReport([finding({ file: "tests/`odd`.ts", line: 1 })]));
    expect(body).toContain("- `` tests/`odd`.ts:1 `` **adds**");
  });

  it("truncates long summaries in the summary but not in details", () => {
    const long = "x".repeat(300);
    const body = renderPrComment(buildTriageReport([finding({ summary: long })]));
    const summaryLine = summaryLines(body)[2];
    expect(summaryLine.endsWith("…")).toBe(true);
    expect(summaryLine).not.toContain(long);
    expect(detailsBlock(body)).toContain(long);
  });

  it("does not split astral characters when truncating", () => {
    const body = renderPrComment(buildTriageReport([finding({ summary: "😀".repeat(200) })]));
    expect(body).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it("is deterministic regardless of input order", () => {
    const findings = manyFindings(8).findings;
    const forward = renderPrComment(buildTriageReport(findings, "npx vitest run"));
    const reversed = renderPrComment(buildTriageReport([...findings].reverse(), "npx vitest run"));
    expect(reversed).toBe(forward);
    expect(renderPrComment(buildTriageReport(findings, "npx vitest run"))).toBe(forward);
  });
});

describe("isStickyComment", () => {
  it("detects bodies that start with the marker, allowing leading whitespace", () => {
    expect(isStickyComment(renderPrComment(manyFindings(1)))).toBe(true);
    expect(isStickyComment(`\n  ${STICKY_MARKER}\nold`)).toBe(true);
  });

  it("rejects empty bodies, quoted markers, and other marker versions", () => {
    expect(isStickyComment(null)).toBe(false);
    expect(isStickyComment(undefined)).toBe(false);
    expect(isStickyComment("")).toBe(false);
    expect(isStickyComment(`> ${STICKY_MARKER}`)).toBe(false);
    expect(isStickyComment("<!-- pr-triage:v2 -->")).toBe(false);
    expect(isStickyComment("<!-- pr-triage:comment -->")).toBe(false);
  });
});

describe("findPriorComment", () => {
  const body = renderPrComment(manyFindings(2));

  it("returns null for no comments or no matches", () => {
    expect(findPriorComment([])).toBeNull();
    expect(findPriorComment([{ id: 1, body: "LGTM" }, { id: 2, body: null }, { id: 3 }])).toBeNull();
  });

  it("returns the first comment carrying the marker", () => {
    const comments = [
      { id: 1, body: "first!" },
      { id: 2, body },
      { id: "IC_3", body: `${STICKY_MARKER}\nnewer` },
    ];
    expect(findPriorComment(comments)).toBe(comments[1]);
  });

  it("ignores comments that only quote the marker", () => {
    expect(findPriorComment([{ id: 1, body: `> ${STICKY_MARKER}\n\nWhy?` }])).toBeNull();
  });

  it("filters by author login when requested", () => {
    const comments = [
      { id: 1, body, user: { login: "mallory" } },
      { id: 2, body, user: null },
      { id: 3, body, user: { login: "github-actions[bot]" } },
    ];
    expect(findPriorComment(comments, { authorLogin: "github-actions[bot]" })?.id).toBe(3);
    expect(findPriorComment(comments, { authorLogin: "nobody" })).toBeNull();
    expect(findPriorComment(comments)?.id).toBe(1);
  });
});
