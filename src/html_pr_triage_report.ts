// Deterministic, self-contained HTML PR triage and failure-correlation report.
//
// Zero runtime dependencies: the page embeds its own stylesheet, loads no
// external resources (a restrictive Content-Security-Policy is set so the
// artifact stays inert when opened from CI storage), and escapes every piece
// of input text. The same input always renders to the same document,
// regardless of failure or changed-file order.

import { correlateFailures } from "./correlate.js";
import type { ChangedFile, CorrelatedFailure, FailureInput } from "./correlate.js";
import { escapeHtml } from "./html_report.js";

export interface PrTriageHtmlInput {
  /** Document title and page heading. */
  title?: string;
  repo?: string;
  prNumber?: number;
  commitSha?: string;
  failures: readonly FailureInput[];
  changedFiles: readonly ChangedFile[];
  /** Command a reviewer can run locally to reproduce the failures. */
  verifyCommand?: string;
}

type Relation = CorrelatedFailure["relation"];

interface CorrelatedRow {
  failure: FailureInput;
  correlation: CorrelatedFailure;
}

const DEFAULT_TITLE = "PR Triage and Failure Correlation";
const ALL_CLEAR = "All clear: no failures to report.";
const NO_CHANGED_FILES = "No changed files were provided.";
const UNCATEGORIZED = "uncategorized";
const SHORT_SHA_LENGTH = 7;

const RELATION_ORDER: readonly Relation[] = [
  "direct",
  "test_counterpart",
  "same_directory",
  "unrelated",
];

const RELATION_LABELS: Readonly<Record<Relation, string>> = {
  direct: "Direct",
  test_counterpart: "Test counterpart",
  same_directory: "Same directory",
  unrelated: "Unrelated",
};

const CSP = "default-src 'none'; style-src 'unsafe-inline'";

const STYLE = [
  "body{font-family:system-ui,sans-serif;margin:2rem;color:#1f2328;}",
  "table{border-collapse:collapse;width:100%;margin-bottom:1.5rem;}",
  "th,td{border:1px solid #d0d7de;padding:.4rem .6rem;text-align:left;vertical-align:top;}",
  ".message{white-space:pre-wrap;}",
  ".badge{display:inline-block;padding:.1rem .5rem;border-radius:1rem;color:#fff;font-size:.8rem;}",
  ".relation-direct{background:#cf222e;}",
  ".relation-test_counterpart{background:#bc4c00;}",
  ".relation-same_directory{background:#bf8700;}",
  ".relation-unrelated{background:#6e7781;}",
  ".all-clear{color:#1a7f37;}",
].join("");

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function plural(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

function formatScore(score: number): string {
  return `${Math.round(score * 100)}%`;
}

function formatPathList(paths: readonly string[]): string {
  if (paths.length === 0) return "-";
  const items = paths.map((path) => `<li><code>${escapeHtml(path)}</code></li>`);
  return `<ul>${items.join("")}</ul>`;
}

function formatMeta(input: PrTriageHtmlInput): string | null {
  const parts: string[] = [];
  if (input.repo !== undefined) parts.push(escapeHtml(input.repo));
  if (input.prNumber !== undefined) parts.push(`#${input.prNumber}`);
  if (input.commitSha !== undefined) {
    parts.push(`@ <code>${escapeHtml(input.commitSha.slice(0, SHORT_SHA_LENGTH))}</code>`);
  }
  return parts.length > 0 ? `<p class="meta">${parts.join(" ")}</p>` : null;
}

function renderSummary(rows: readonly CorrelatedRow[], changedCount: number): string[] {
  const counts = new Map<Relation, number>(RELATION_ORDER.map((relation) => [relation, 0]));
  for (const { correlation } of rows) {
    counts.set(correlation.relation, (counts.get(correlation.relation) ?? 0) + 1);
  }
  const countRows = RELATION_ORDER.map(
    (relation) => `<tr><th>${RELATION_LABELS[relation]}</th><td>${counts.get(relation)}</td></tr>`,
  );
  return [
    "<h2>Summary</h2>",
    `<p class="totals"><strong>${plural(rows.length, "failure")}</strong> across <strong>${plural(changedCount, "changed file")}</strong></p>`,
    '<table class="summary">',
    ...countRows,
    "</table>",
  ];
}

function renderFailureRow({ failure, correlation }: CorrelatedRow): string {
  const relation = correlation.relation;
  const cells = [
    escapeHtml(failure.id),
    escapeHtml(failure.category ?? UNCATEGORIZED),
    failure.file === undefined ? "-" : `<code>${escapeHtml(failure.file)}</code>`,
    `<span class="message">${escapeHtml(failure.message)}</span>`,
    `<span class="badge relation-${relation}">${RELATION_LABELS[relation]}</span>`,
    formatScore(correlation.score),
    formatPathList(correlation.matchedFiles),
    escapeHtml(correlation.reason),
  ];
  return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
}

// Strongest correlation first; then by id, file and message so failures that
// share an id are still ordered deterministically.
function compareCorrelated(a: CorrelatedRow, b: CorrelatedRow): number {
  return (
    b.correlation.score - a.correlation.score ||
    compareStrings(a.failure.id, b.failure.id) ||
    compareStrings(a.failure.file ?? "", b.failure.file ?? "") ||
    compareStrings(a.failure.message, b.failure.message)
  );
}

function renderFailures(rows: readonly CorrelatedRow[]): string[] {
  if (rows.length === 0) return ["<h2>Failures</h2>", `<p class="all-clear">${ALL_CLEAR}</p>`];
  return [
    "<h2>Failures</h2>",
    '<table class="failures">',
    "<thead><tr><th>ID</th><th>Category</th><th>File</th><th>Message</th><th>Relation</th><th>Score</th><th>Matched changed files</th><th>Reason</th></tr></thead>",
    "<tbody>",
    ...rows.map(renderFailureRow),
    "</tbody>",
    "</table>",
  ];
}

function formatLineDelta(changed: ChangedFile): string {
  if (changed.additions === undefined && changed.deletions === undefined) return "-";
  return `+${changed.additions ?? 0} / -${changed.deletions ?? 0}`;
}

function renderChangedFiles(changedFiles: readonly ChangedFile[]): string[] {
  if (changedFiles.length === 0) return ["<h2>Changed files</h2>", `<p>${NO_CHANGED_FILES}</p>`];
  const rows = [...changedFiles]
    .sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.status ?? "", b.status ?? ""))
    .map(
      (changed) =>
        `<tr><td><code>${escapeHtml(changed.path)}</code></td><td>${escapeHtml(changed.status ?? "-")}</td><td>${formatLineDelta(changed)}</td></tr>`,
    );
  return [
    "<h2>Changed files</h2>",
    '<table class="changed-files">',
    "<thead><tr><th>Path</th><th>Status</th><th>Lines</th></tr></thead>",
    "<tbody>",
    ...rows,
    "</tbody>",
    "</table>",
  ];
}

export function renderPrTriageHtml(input: PrTriageHtmlInput): string {
  const title = escapeHtml(input.title ?? DEFAULT_TITLE);
  // Correlate one failure at a time so each result stays paired with its
  // failure even when ids repeat.
  const rows = input.failures
    .map((failure) => ({
      failure,
      correlation: correlateFailures([failure], input.changedFiles)[0],
    }))
    .sort(compareCorrelated);
  const lines = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    `<title>${title}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    `<h1>${title}</h1>`,
  ];
  const meta = formatMeta(input);
  if (meta !== null) lines.push(meta);
  if (input.verifyCommand !== undefined) {
    lines.push(`<p class="verify">Verify locally: <code>${escapeHtml(input.verifyCommand)}</code></p>`);
  }
  lines.push(
    ...renderSummary(rows, input.changedFiles.length),
    ...renderFailures(rows),
    ...renderChangedFiles(input.changedFiles),
    "</body>",
    "</html>",
  );
  return lines.join("\n") + "\n";
}
