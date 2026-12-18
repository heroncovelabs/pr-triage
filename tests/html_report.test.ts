import { describe, expect, it } from "vitest";
import { escapeHtml, renderTriageHtml, severityForCategory } from "../src/html_report.js";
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
  prNumber: 42,
  commitSha: "0123456789abcdef",
  findings: [
    finding({ id: "t1", category: "timeout", file: "src/slow.ts", line: 9, confidence: 0.4 }),
    finding({ id: "u1", category: "mystery", confidence: 0.9 }),
    finding({
      id: "c1",
      file: "src/a.ts",
      line: 3,
      confidence: 0.6,
      relatedFiles: ["src/b.ts", "src/a.ts", "src/b.ts"],
    }),
    finding({ id: "c2", file: "src/b.ts", confidence: 0.9 }),
  ],
};

function rowIds(html: string): string[] {
  return [...html.matchAll(/<tr><td><span[^>]*>[a-z]+<\/span><\/td><td>([^<]*)<\/td>/g)].map((m) => m[1]);
}

describe("escapeHtml", () => {
  it("escapes all HTML metacharacters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });

  it("escapes ampersands before other entities so input entities are not decoded", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });
});

describe("severityForCategory", () => {
  it("maps change-caused, environmental and unknown categories", () => {
    expect(severityForCategory("code_regression")).toBe("high");
    expect(severityForCategory("type_or_lint")).toBe("high");
    expect(severityForCategory("dependency_or_lockfile")).toBe("high");
    expect(severityForCategory("timeout")).toBe("medium");
    expect(severityForCategory("env_flake")).toBe("medium");
    expect(severityForCategory("mystery")).toBe("low");
    expect(severityForCategory("constructor")).toBe("low");
  });
});

describe("renderTriageHtml", () => {
  it("renders a complete self-contained document", () => {
    const html = renderTriageHtml(REPORT);
    expect(html.startsWith("<!DOCTYPE html>\n")).toBe(true);
    expect(html.endsWith("</html>\n")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("<style>");
    expect(html).toContain("<title>PR Triage Report</title>");
    expect(html).toContain("<h1>PR Triage Report</h1>");
  });

  it("references no external scripts, stylesheets or resources", () => {
    const html = renderTriageHtml(REPORT, {
      retryAdvice: { shouldRetry: true, classification: "transient", reasons: ["NETWORK_ERROR"] },
    });
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/\b(?:src|href)=/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/https?:/i);
  });

  it("includes repo, PR number and short SHA", () => {
    const html = renderTriageHtml(REPORT);
    expect(html).toContain('<p class="meta">acme/widgets #42 @ <code>0123456</code></p>');
    expect(html).not.toContain("0123456789abcdef");
  });

  it("omits the meta line when no header fields are present", () => {
    expect(renderTriageHtml({ findings: [] })).not.toContain('class="meta"');
  });

  it("renders an all-clear message and no table for an empty report", () => {
    const html = renderTriageHtml({ findings: [] });
    expect(html).toContain('<p class="all-clear">All clear: no findings to report.</p>');
    expect(html).not.toContain("<table>");
  });

  it("orders findings by severity, then confidence, location and id", () => {
    const html = renderTriageHtml(REPORT);
    expect(rowIds(html)).toEqual(["c2", "c1", "t1", "u1"]);
    expect(html).toContain("<strong>4 findings</strong>");
  });

  it("renders severity badges for each finding", () => {
    const html = renderTriageHtml(REPORT);
    expect(html.match(/<span class="badge severity-high">high<\/span>/g)).toHaveLength(2);
    expect(html.match(/<span class="badge severity-medium">medium<\/span>/g)).toHaveLength(1);
    expect(html.match(/<span class="badge severity-low">low<\/span>/g)).toHaveLength(1);
  });

  it("renders correlated diff paths sorted and deduplicated", () => {
    const html = renderTriageHtml(REPORT);
    expect(html).toContain(
      '<ul class="diff-paths"><li><code>src/a.ts</code></li><li><code>src/b.ts</code></li></ul>',
    );
  });

  it("renders a dash when there are no correlated diff paths or location", () => {
    const html = renderTriageHtml({ findings: [finding({ id: "x", relatedFiles: [] })] });
    expect(html).toContain("<td>-</td><td>50%</td><td>Something failed</td><td>-</td>");
  });

  it("formats locations and confidence", () => {
    const html = renderTriageHtml({
      findings: [
        finding({ id: "a", file: "src/a.ts", line: 7, confidence: 1.7 }),
        finding({ id: "b", file: "src/b.ts", confidence: Number.NaN }),
        finding({ id: "c", file: "src/c.ts", confidence: -1 }),
      ],
    });
    expect(html).toContain("<td><code>src/a.ts:7</code></td><td>100%</td>");
    expect(html).toContain("<td><code>src/b.ts</code></td><td>n/a</td>");
    expect(html).toContain("<td><code>src/c.ts</code></td><td>0%</td>");
  });

  it("escapes every piece of report text", () => {
    const payload = `<script>alert("x")</script>`;
    const html = renderTriageHtml(
      {
        repo: payload,
        commitSha: "<b>sha",
        findings: [
          finding({
            id: payload,
            category: payload,
            file: payload,
            summary: payload,
            relatedFiles: [payload],
          }),
        ],
      },
      {
        title: payload,
        retryAdvice: { shouldRetry: false, classification: "unknown", reasons: [] },
      },
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("<title>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</title>");
  });

  it("renders a retry-recommended banner for transient failures", () => {
    const html = renderTriageHtml(REPORT, {
      retryAdvice: {
        shouldRetry: true,
        classification: "transient",
        reasons: ["NETWORK_ERROR", "DNS_FAILURE"],
      },
    });
    expect(html).toContain(
      '<div class="banner banner-retry" role="status"><strong>Retry recommended: failures look transient.</strong> Classification: transient. Reasons: NETWORK_ERROR, DNS_FAILURE.</div>',
    );
  });

  it("renders a retry-not-recommended banner without reasons", () => {
    const html = renderTriageHtml(REPORT, {
      retryAdvice: { shouldRetry: false, classification: "deterministic", reasons: [] },
    });
    expect(html).toContain('class="banner banner-no-retry"');
    expect(html).toContain("Retry not recommended");
    expect(html).toContain("Classification: deterministic.</div>");
    expect(html).not.toContain("Reasons:");
  });

  it("omits the banner when no retry advice is given", () => {
    expect(renderTriageHtml(REPORT)).not.toContain('class="banner');
  });

  it("truncates findings to maxFindings and reports how many are hidden", () => {
    const html = renderTriageHtml(REPORT, { maxFindings: 1 });
    expect(rowIds(html)).toEqual(["c2"]);
    expect(html).toContain(
      '<p class="truncated">3 more findings not shown (showing 1 of 4).</p>',
    );
  });

  it("renders an empty table with a truncation note when maxFindings is 0", () => {
    const html = renderTriageHtml(REPORT, { maxFindings: 0 });
    expect(rowIds(html)).toEqual([]);
    expect(html).toContain("4 more findings not shown (showing 0 of 4).");
  });

  it("omits the truncation note when all findings fit", () => {
    expect(renderTriageHtml(REPORT, { maxFindings: 4 })).not.toContain('class="truncated"');
  });

  it.each([-1, 1.5, Number.NaN, Infinity])("rejects invalid maxFindings %s", (maxFindings) => {
    expect(() => renderTriageHtml(REPORT, { maxFindings })).toThrow(RangeError);
  });

  it("is deterministic regardless of input order and does not mutate the report", () => {
    const snapshot = JSON.parse(JSON.stringify(REPORT));
    const reversed: TriageReport = { ...REPORT, findings: [...REPORT.findings].reverse() };
    expect(renderTriageHtml(reversed)).toBe(renderTriageHtml(REPORT));
    expect(REPORT).toEqual(snapshot);
  });
});
