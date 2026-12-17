// Deterministic PR triage summary renderer.
//
// Zero runtime dependencies: the same report always renders to the same
// Markdown comment and JSON document, regardless of input finding order.

export interface TriageFinding {
  id: string;
  category: string;
  file?: string;
  line?: number;
  summary: string;
  confidence: number;
  relatedFiles?: string[];
}

export interface TriageReport {
  repo?: string;
  prNumber?: number;
  commitSha?: string;
  findings: TriageFinding[];
}

export interface RenderMarkdownOptions {
  maxFindings?: number;
}

const TITLE = "## PR Triage Summary";
const ALL_CLEAR = "✅ All clear: no findings to report.";
const SHORT_SHA_LENGTH = 7;

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Categories alphabetically; within a category, most confident first, then by
// location and id so ties are broken deterministically.
function compareFindings(a: TriageFinding, b: TriageFinding): number {
  return (
    compareStrings(a.category, b.category) ||
    b.confidence - a.confidence ||
    compareStrings(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.id, b.id)
  );
}

function sortFindings(findings: readonly TriageFinding[]): TriageFinding[] {
  return [...findings].sort(compareFindings);
}

// Escapes text for use inside a single GFM table cell: Markdown/HTML
// metacharacters are backslash-escaped (backslashes first, so an input `\|`
// cannot un-escape the pipe) and line breaks become `<br>`.
function escapeCell(text: string): string {
  return text
    .replace(/[\\`*_[\]<>|~]/g, "\\$&")
    .replace(/\r\n?|\n/g, "<br>");
}

function formatLocation(finding: TriageFinding): string {
  if (finding.file === undefined) return "-";
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  return escapeCell(location);
}

function formatConfidence(confidence: number): string {
  if (!Number.isFinite(confidence)) return "n/a";
  const clamped = Math.min(1, Math.max(0, confidence));
  return `${Math.round(clamped * 100)}%`;
}

function formatRelated(relatedFiles: readonly string[] | undefined): string {
  if (relatedFiles === undefined || relatedFiles.length === 0) return "-";
  return relatedFiles.map(escapeCell).join(", ");
}

function formatHeaderMeta(report: TriageReport): string | null {
  const parts: string[] = [];
  if (report.repo !== undefined) parts.push(escapeCell(report.repo));
  if (report.prNumber !== undefined) parts.push(`#${report.prNumber}`);
  if (report.commitSha !== undefined) {
    parts.push(`@ ${escapeCell(report.commitSha.slice(0, SHORT_SHA_LENGTH))}`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function resolveLimit(maxFindings: number | undefined): number {
  if (maxFindings === undefined) return Infinity;
  if (!Number.isInteger(maxFindings) || maxFindings < 0) {
    throw new RangeError(`maxFindings must be a non-negative integer, got ${maxFindings}`);
  }
  return maxFindings;
}

export function renderTriageMarkdown(
  report: TriageReport,
  options: RenderMarkdownOptions = {},
): string {
  const limit = resolveLimit(options.maxFindings);
  const lines: string[] = [TITLE];
  const meta = formatHeaderMeta(report);
  if (meta !== null) lines.push("", meta);

  const sorted = sortFindings(report.findings);
  if (sorted.length === 0) {
    lines.push("", ALL_CLEAR);
    return lines.join("\n") + "\n";
  }

  const categoryCount = new Set(sorted.map((finding) => finding.category)).size;
  lines.push(
    "",
    `**${plural(sorted.length, "finding")}** across ${plural(categoryCount, "category", "categories")}.`,
  );

  const shown = sorted.slice(0, limit);
  let currentCategory: string | null = null;
  for (const finding of shown) {
    if (finding.category !== currentCategory) {
      currentCategory = finding.category;
      const total = sorted.filter((f) => f.category === currentCategory).length;
      lines.push(
        "",
        `### ${escapeCell(currentCategory)} (${total})`,
        "",
        "| ID | Location | Confidence | Summary | Related |",
        "| --- | --- | --- | --- | --- |",
      );
    }
    lines.push(
      `| ${escapeCell(finding.id)} | ${formatLocation(finding)} | ${formatConfidence(finding.confidence)} | ${escapeCell(finding.summary)} | ${formatRelated(finding.relatedFiles)} |`,
    );
  }

  const hidden = sorted.length - shown.length;
  if (hidden > 0) {
    lines.push(
      "",
      `_${plural(hidden, "more finding")} not shown (showing ${shown.length} of ${sorted.length})._`,
    );
  }
  return lines.join("\n") + "\n";
}

function normalizeFinding(finding: TriageFinding): TriageFinding {
  const normalized: TriageFinding = {
    id: finding.id,
    category: finding.category,
    summary: finding.summary,
    confidence: finding.confidence,
  };
  if (finding.file !== undefined) normalized.file = finding.file;
  if (finding.line !== undefined) normalized.line = finding.line;
  if (finding.relatedFiles !== undefined) normalized.relatedFiles = [...finding.relatedFiles];
  return normalized;
}

export function renderTriageJson(report: TriageReport): string {
  // Built key by key so the property order is fixed and absent fields are omitted.
  const header: Omit<TriageReport, "findings"> = {};
  if (report.repo !== undefined) header.repo = report.repo;
  if (report.prNumber !== undefined) header.prNumber = report.prNumber;
  if (report.commitSha !== undefined) header.commitSha = report.commitSha;
  const output: TriageReport = {
    ...header,
    findings: sortFindings(report.findings).map(normalizeFinding),
  };
  return JSON.stringify(output, null, 2) + "\n";
}
