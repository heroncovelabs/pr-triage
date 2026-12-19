import { describe, expect, it } from "vitest";
import type { ChangedFile, FailureInput } from "../src/correlate.js";
import { renderPrTriageHtml } from "../src/html_pr_triage_report.js";
import type { PrTriageHtmlInput } from "../src/html_pr_triage_report.js";

const failures: FailureInput[] = [
  { id: "F2", file: "docs/guide.md", message: "link check failed", category: "env_flake" },
  { id: "F1", file: "src/foo.test.ts", message: "expected 1 to be 2", category: "code_regression" },
  { id: "F3", file: "src/api/client.ts", message: "type error" },
];

const changedFiles: ChangedFile[] = [
  { path: "src/foo.ts", status: "modified", additions: 4, deletions: 1 },
  { path: "src/api/client.ts", status: "added", additions: 20 },
];

function baseInput(overrides: Partial<PrTriageHtmlInput> = {}): PrTriageHtmlInput {
  return { failures, changedFiles, ...overrides };
}

function failureRows(html: string): string[] {
  const body = /<table class="failures">[\s\S]*?<tbody>\n([\s\S]*?)\n<\/tbody>/.exec(html);
  return body === null ? [] : body[1].split("\n");
}

describe("renderPrTriageHtml", () => {
  it("renders a standalone document with no external resources", () => {
    const html = renderPrTriageHtml(baseInput());
    expect(html.startsWith('<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n')).toBe(true);
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    );
    expect(html).toContain("<title>PR Triage and Failure Correlation</title>");
    expect(html).toContain("<h1>PR Triage and Failure Correlation</h1>");
    expect(html).not.toMatch(/<script|<link|src=|href=/);
    expect(html.endsWith("</body>\n</html>\n")).toBe(true);
  });

  it("orders failures by correlation strength, then id", () => {
    const rows = failureRows(renderPrTriageHtml(baseInput()));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("<td>F3</td>");
    expect(rows[0]).toContain('<span class="badge relation-direct">Direct</span>');
    expect(rows[0]).toContain("<td>100%</td>");
    expect(rows[1]).toContain("<td>F1</td>");
    expect(rows[1]).toContain('<span class="badge relation-test_counterpart">Test counterpart</span>');
    expect(rows[1]).toContain("<td>85%</td>");
    expect(rows[1]).toContain("<ul><li><code>src/foo.ts</code></li></ul>");
    expect(rows[2]).toContain("<td>F2</td>");
    expect(rows[2]).toContain('<span class="badge relation-unrelated">Unrelated</span>');
    expect(rows[2]).toContain("<td>0%</td>");
  });

  it("renders category, location, message and correlation reason per failure", () => {
    const rows = failureRows(renderPrTriageHtml(baseInput()));
    expect(rows[1]).toBe(
      "<tr><td>F1</td><td>code_regression</td><td><code>src/foo.test.ts</code></td>" +
        '<td><span class="message">expected 1 to be 2</span></td>' +
        '<td><span class="badge relation-test_counterpart">Test counterpart</span></td><td>85%</td>' +
        "<td><ul><li><code>src/foo.ts</code></li></ul></td>" +
        "<td>Failure file src/foo.test.ts is the test counterpart of changed file(s): src/foo.ts.</td></tr>",
    );
    expect(rows[0]).toContain("<td>uncategorized</td>");
    expect(rows[2]).toContain("<td>-</td><td>No changed file relates to failure file docs/guide.md.</td>");
  });

  it("summarizes failure counts per relation", () => {
    const html = renderPrTriageHtml(baseInput());
    expect(html).toContain('<p class="totals"><strong>3 failures</strong> across <strong>2 changed files</strong></p>');
    expect(html).toContain("<tr><th>Direct</th><td>1</td></tr>");
    expect(html).toContain("<tr><th>Test counterpart</th><td>1</td></tr>");
    expect(html).toContain("<tr><th>Same directory</th><td>0</td></tr>");
    expect(html).toContain("<tr><th>Unrelated</th><td>1</td></tr>");
  });

  it("lists changed files sorted by path with status and line deltas", () => {
    const html = renderPrTriageHtml(
      baseInput({ changedFiles: [...changedFiles, { path: "README.md" }] }),
    );
    const section = html.slice(html.indexOf('<table class="changed-files">'));
    expect(section).toContain(
      [
        "<tr><td><code>README.md</code></td><td>-</td><td>-</td></tr>",
        "<tr><td><code>src/api/client.ts</code></td><td>added</td><td>+20 / -0</td></tr>",
        "<tr><td><code>src/foo.ts</code></td><td>modified</td><td>+4 / -1</td></tr>",
      ].join("\n"),
    );
  });

  it("renders PR metadata and the verify command when provided", () => {
    const html = renderPrTriageHtml(
      baseInput({
        repo: "acme/widgets",
        prNumber: 42,
        commitSha: "0123456789abcdef",
        verifyCommand: "npx vitest run src/foo.test.ts",
      }),
    );
    expect(html).toContain('<p class="meta">acme/widgets #42 @ <code>0123456</code></p>');
    expect(html).toContain('<p class="verify">Verify locally: <code>npx vitest run src/foo.test.ts</code></p>');
  });

  it("omits metadata and verify sections when absent", () => {
    const html = renderPrTriageHtml(baseInput());
    expect(html).not.toContain('class="meta"');
    expect(html).not.toContain('class="verify"');
  });

  it("uses a custom title for both the title element and heading", () => {
    const html = renderPrTriageHtml(baseInput({ title: "Nightly <triage>" }));
    expect(html).toContain("<title>Nightly &lt;triage&gt;</title>");
    expect(html).toContain("<h1>Nightly &lt;triage&gt;</h1>");
  });

  it("escapes every piece of user-controlled text", () => {
    const evil = `<script>alert("x")</script>&'`;
    const escaped = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;";
    const html = renderPrTriageHtml({
      title: evil,
      repo: evil,
      commitSha: "<img>",
      verifyCommand: evil,
      failures: [{ id: evil, file: `src/${evil}.ts`, message: evil, category: evil }],
      changedFiles: [{ path: `src/${evil}.ts`, status: evil as ChangedFile["status"] }],
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img>");
    expect(html).toContain(`<title>${escaped}</title>`);
    expect(html).toContain(`<td>${escaped}</td><td>${escaped}</td><td><code>src/${escaped}.ts</code></td>`);
    expect(html).toContain(`<span class="message">${escaped}</span>`);
    expect(html).toContain(`<li><code>src/${escaped}.ts</code></li>`);
    expect(html).toContain(`<td>Failure file src/${escaped}.ts was changed in this PR.</td>`);
    expect(html).toContain(`<td><code>src/${escaped}.ts</code></td><td>${escaped}</td>`);
  });

  it("preserves multi-line messages inside a pre-wrap span", () => {
    const html = renderPrTriageHtml(
      baseInput({ failures: [{ id: "M", file: "src/foo.ts", message: "line one\nline two" }] }),
    );
    expect(html).toContain('<span class="message">line one\nline two</span>');
    expect(html).toContain(".message{white-space:pre-wrap;}");
  });

  it("shows an all-clear message when there are no failures", () => {
    const html = renderPrTriageHtml(baseInput({ failures: [] }));
    expect(html).toContain('<p class="all-clear">All clear: no failures to report.</p>');
    expect(html).not.toContain('<table class="failures">');
    expect(html).toContain("<strong>0 failures</strong>");
  });

  it("notes when no changed files were provided and marks failures unrelated", () => {
    const html = renderPrTriageHtml(baseInput({ changedFiles: [] }));
    expect(html).toContain("<p>No changed files were provided.</p>");
    expect(html).not.toContain('<table class="changed-files">');
    expect(html).toContain("across <strong>0 changed files</strong>");
    expect(html).toContain("<tr><th>Unrelated</th><td>3</td></tr>");
  });

  it("uses singular wording for single counts", () => {
    const html = renderPrTriageHtml({
      failures: [{ id: "A", file: "src/foo.ts", message: "boom" }],
      changedFiles: [{ path: "src/foo.ts" }],
    });
    expect(html).toContain("<strong>1 failure</strong> across <strong>1 changed file</strong>");
  });

  it("renders failures without a file as unrelated with a dash location", () => {
    const rows = failureRows(
      renderPrTriageHtml(baseInput({ failures: [{ id: "X", message: "process crashed" }] })),
    );
    expect(rows).toEqual([
      "<tr><td>X</td><td>uncategorized</td><td>-</td>" +
        '<td><span class="message">process crashed</span></td>' +
        '<td><span class="badge relation-unrelated">Unrelated</span></td><td>0%</td>' +
        "<td>-</td><td>Failure has no associated file.</td></tr>",
    ]);
  });

  it("keeps duplicate failure ids paired with their own correlation", () => {
    const rows = failureRows(
      renderPrTriageHtml({
        failures: [
          { id: "dup", file: "lib/other.ts", message: "second" },
          { id: "dup", file: "src/foo.ts", message: "first" },
        ],
        changedFiles: [{ path: "src/foo.ts" }],
      }),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('<span class="message">first</span>');
    expect(rows[0]).toContain("relation-direct");
    expect(rows[1]).toContain('<span class="message">second</span>');
    expect(rows[1]).toContain("relation-unrelated");
  });

  it("reports same-directory correlations", () => {
    const rows = failureRows(
      renderPrTriageHtml({
        failures: [{ id: "S", file: "src/api/server.ts", message: "boom" }],
        changedFiles: [{ path: "src/api/client.ts" }],
      }),
    );
    expect(rows[0]).toContain('<span class="badge relation-same_directory">Same directory</span>');
    expect(rows[0]).toContain("<td>50%</td>");
  });

  it("is deterministic regardless of input order", () => {
    const forward = renderPrTriageHtml(baseInput());
    const reversed = renderPrTriageHtml({
      failures: [...failures].reverse(),
      changedFiles: [...changedFiles].reverse(),
    });
    expect(reversed).toBe(forward);
    expect(renderPrTriageHtml(baseInput())).toBe(forward);
  });

  it("does not mutate its input", () => {
    const input = baseInput({ failures: [...failures], changedFiles: [...changedFiles] });
    const snapshot = JSON.stringify(input);
    renderPrTriageHtml(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
