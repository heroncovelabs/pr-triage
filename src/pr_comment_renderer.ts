// Sticky PR comment renderer for `TriageReport`s.
//
// The comment opens with a hidden HTML marker so later runs can find and edit
// their own comment, followed by a short summary (never more than
// `MAX_SUMMARY_LINES` lines, marker included) and a collapsible <details>
// block listing every finding.

import type { FailureFinding, TriageReport } from "./types.js";

export const STICKY_MARKER = "<!-- pr-triage:v1 -->";

/** Upper bound on the number of lines before the <details> block. */
export const MAX_SUMMARY_LINES = 10;

/** Findings listed in the summary; the rest are only in the details block. */
export const SUMMARY_FINDING_LIMIT = 5;

const SUMMARY_TEXT_MAX_LENGTH = 120;

export interface PrComment {
  id: number | string;
  body?: string | null;
  user?: { login?: string | null } | null;
}

export interface FindPriorCommentOptions {
  /** Only consider comments authored by this login (e.g. "github-actions[bot]"). */
  authorLogin?: string;
}

// Collapses whitespace to single spaces and escapes HTML so finding text can
// neither break the list layout nor inject tags (or a fake marker).
function inlineText(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function truncate(text: string, maxLength: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, maxLength - 1).join("").trimEnd()}…`;
}

// Wraps `text` in a code span whose fence is longer than any backtick run in it.
function codeSpan(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = longestRun > 0 ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function location(finding: FailureFinding): string | null {
  if (finding.file === null || finding.file.trim() === "") return null;
  const file = finding.file.replace(/\s+/g, " ").trim();
  return codeSpan(finding.line === null ? file : `${file}:${finding.line}`);
}

function findingLine(finding: FailureFinding, maxSummaryLength: number): string {
  const parts: string[] = [];
  const where = location(finding);
  if (where !== null) parts.push(where);
  if (finding.testName !== null && finding.testName.trim() !== "") {
    parts.push(`**${inlineText(finding.testName)}**`);
  }
  const summary = truncate(inlineText(finding.summary), maxSummaryLength);
  const label = parts.length > 0 ? `${parts.join(" ")}: ` : "";
  return `- ${label}${summary || "_(no summary)_"}`;
}

function headline(report: TriageReport): string {
  const count = report.findings.length;
  const noun = count === 1 ? "failure" : "failures";
  return `### PR triage: ${count} ${noun} (${inlineText(report.ecosystem)})`;
}

export function renderPrComment(report: TriageReport): string {
  if (report.findings.length === 0) {
    return `${STICKY_MARKER}\n### PR triage: all clear\n\nNo failures found.\n`;
  }

  // Worst case: marker, headline, 5 findings, "more", blank, verify = 10 lines.
  const summary = [STICKY_MARKER, headline(report)];
  const shown = report.findings.slice(0, SUMMARY_FINDING_LIMIT);
  for (const finding of shown) summary.push(findingLine(finding, SUMMARY_TEXT_MAX_LENGTH));
  const hidden = report.findings.length - shown.length;
  if (hidden > 0) summary.push(`- …and ${hidden} more`);
  if (report.suggestedVerifyCommand !== null && report.suggestedVerifyCommand.trim() !== "") {
    const command = report.suggestedVerifyCommand.replace(/\s+/g, " ").trim();
    summary.push("", `Verify locally: ${codeSpan(command)}`);
  }

  const details = [
    "<details>",
    `<summary>All findings (${report.findings.length})</summary>`,
    "",
    ...report.findings.map((finding) => findingLine(finding, Infinity)),
    "",
    "</details>",
  ];
  return `${summary.join("\n")}\n\n${details.join("\n")}\n`;
}

export function isStickyComment(body: string | null | undefined): boolean {
  return (body ?? "").trimStart().startsWith(STICKY_MARKER);
}

// Returns the first comment (in input order) whose body starts with the marker.
// Comments that merely quote the marker further down are ignored.
export function findPriorComment(
  comments: readonly PrComment[],
  options: FindPriorCommentOptions = {},
): PrComment | null {
  for (const comment of comments) {
    if (options.authorLogin !== undefined && comment.user?.login !== options.authorLogin) continue;
    if (isStickyComment(comment.body)) return comment;
  }
  return null;
}
