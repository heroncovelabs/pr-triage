// Deterministic, self-contained static HTML PR triage report.
//
// Zero runtime dependencies: the page embeds its own stylesheet, loads no
// external JS or CSS, and escapes every piece of report text. The same report
// and options always render to the same document, regardless of input
// finding order.

import type { TriageFinding, TriageReport } from "./render.js";
import type { RetryAdvice } from "./retry_advice.js";

export type HtmlSeverity = "high" | "medium" | "low";

export interface RenderHtmlOptions {
  /** Document title and page heading. */
  title?: string;
  /** Maximum number of findings rendered; all are rendered when omitted. */
  maxFindings?: number;
  /** Adds a retry recommendation banner when provided. */
  retryAdvice?: Pick<RetryAdvice, "shouldRetry" | "classification" | "reasons">;
}

const DEFAULT_TITLE = "PR Triage Report";
const ALL_CLEAR = "All clear: no findings to report.";
const SHORT_SHA_LENGTH = 7;

const SEVERITY_ORDER: readonly HtmlSeverity[] = ["high", "medium", "low"];

// Failures caused by the change are high severity, environmental ones medium,
// matching the failure/warning split used for annotations and SARIF.
// A Map so inherited keys such as "constructor" never match.
const CATEGORY_SEVERITY: ReadonlyMap<string, HtmlSeverity> = new Map([
  ["code_regression", "high"],
  ["type_or_lint", "high"],
  ["dependency_or_lockfile", "high"],
  ["timeout", "medium"],
  ["env_flake", "medium"],
]);

const STYLE = [
  "body{font-family:system-ui,sans-serif;margin:2rem;color:#1f2328;}",
  "table{border-collapse:collapse;width:100%;}",
  "th,td{border:1px solid #d0d7de;padding:.4rem .6rem;text-align:left;vertical-align:top;}",
  ".badge{display:inline-block;padding:.1rem .5rem;border-radius:1rem;color:#fff;font-size:.8rem;}",
  ".severity-high{background:#cf222e;}",
  ".severity-medium{background:#bf8700;}",
  ".severity-low{background:#6e7781;}",
  ".banner{padding:.75rem 1rem;border-radius:.4rem;margin:1rem 0;}",
  ".banner-retry{background:#fff8c5;border:1px solid #d4a72c;}",
  ".banner-no-retry{background:#ffebe9;border:1px solid #cf222e;}",
  ".all-clear{color:#1a7f37;}",
].join("");

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

export function severityForCategory(category: string): HtmlSeverity {
  return CATEGORY_SEVERITY.get(category) ?? "low";
}

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Most severe first; then by category, most confident, location and id so
// ties are broken deterministically.
function compareFindings(a: TriageFinding, b: TriageFinding): number {
  return (
    SEVERITY_ORDER.indexOf(severityForCategory(a.category)) -
      SEVERITY_ORDER.indexOf(severityForCategory(b.category)) ||
    compareStrings(a.category, b.category) ||
    b.confidence - a.confidence ||
    compareStrings(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.id, b.id)
  );
}

function resolveLimit(maxFindings: number | undefined): number {
  if (maxFindings === undefined) return Infinity;
  if (!Number.isInteger(maxFindings) || maxFindings < 0) {
    throw new RangeError(`maxFindings must be a non-negative integer, got ${maxFindings}`);
  }
  return maxFindings;
}

function plural(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

function formatConfidence(confidence: number): string {
  if (!Number.isFinite(confidence)) return "n/a";
  const clamped = Math.min(1, Math.max(0, confidence));
  return `${Math.round(clamped * 100)}%`;
}

function formatLocation(finding: TriageFinding): string {
  if (finding.file === undefined) return "-";
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  return `<code>${escapeHtml(location)}</code>`;
}

function formatDiffPaths(relatedFiles: readonly string[] | undefined): string {
  const paths = [...new Set(relatedFiles ?? [])].sort(compareStrings);
  if (paths.length === 0) return "-";
  const items = paths.map((path) => `<li><code>${escapeHtml(path)}</code></li>`);
  return `<ul class="diff-paths">${items.join("")}</ul>`;
}

function formatMeta(report: TriageReport): string | null {
  const parts: string[] = [];
  if (report.repo !== undefined) parts.push(escapeHtml(report.repo));
  if (report.prNumber !== undefined) parts.push(`#${report.prNumber}`);
  if (report.commitSha !== undefined) {
    parts.push(`@ <code>${escapeHtml(report.commitSha.slice(0, SHORT_SHA_LENGTH))}</code>`);
  }
  return parts.length > 0 ? `<p class="meta">${parts.join(" ")}</p>` : null;
}

function renderRetryBanner(advice: NonNullable<RenderHtmlOptions["retryAdvice"]>): string {
  const variant = advice.shouldRetry ? "retry" : "no-retry";
  const headline = advice.shouldRetry
    ? "Retry recommended: failures look transient."
    : "Retry not recommended: fix the failures before re-running.";
  const reasons =
    advice.reasons.length > 0 ? ` Reasons: ${escapeHtml(advice.reasons.join(", "))}.` : "";
  return (
    `<div class="banner banner-${variant}" role="status">` +
    `<strong>${headline}</strong> Classification: ${escapeHtml(advice.classification)}.${reasons}` +
    `</div>`
  );
}

function renderRow(finding: TriageFinding): string {
  const severity = severityForCategory(finding.category);
  const cells = [
    `<span class="badge severity-${severity}">${severity}</span>`,
    escapeHtml(finding.id),
    escapeHtml(finding.category),
    formatLocation(finding),
    formatConfidence(finding.confidence),
    escapeHtml(finding.summary),
    formatDiffPaths(finding.relatedFiles),
  ];
  return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
}

function renderFindings(report: TriageReport, limit: number): string[] {
  const sorted = [...report.findings].sort(compareFindings);
  if (sorted.length === 0) return [`<p class="all-clear">${ALL_CLEAR}</p>`];

  const shown = sorted.slice(0, limit);
  const lines = [
    `<p class="totals"><strong>${plural(sorted.length, "finding")}</strong></p>`,
    "<table>",
    "<thead><tr><th>Severity</th><th>ID</th><th>Category</th><th>Location</th><th>Confidence</th><th>Summary</th><th>Correlated diff paths</th></tr></thead>",
    "<tbody>",
    ...shown.map(renderRow),
    "</tbody>",
    "</table>",
  ];
  const hidden = sorted.length - shown.length;
  if (hidden > 0) {
    lines.push(
      `<p class="truncated">${plural(hidden, "more finding")} not shown (showing ${shown.length} of ${sorted.length}).</p>`,
    );
  }
  return lines;
}

export function renderTriageHtml(report: TriageReport, options: RenderHtmlOptions = {}): string {
  const limit = resolveLimit(options.maxFindings);
  const title = escapeHtml(options.title ?? DEFAULT_TITLE);
  const lines = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${title}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    `<h1>${title}</h1>`,
  ];
  const meta = formatMeta(report);
  if (meta !== null) lines.push(meta);
  if (options.retryAdvice !== undefined) lines.push(renderRetryBanner(options.retryAdvice));
  lines.push(...renderFindings(report, limit), "</body>", "</html>");
  return lines.join("\n") + "\n";
}
