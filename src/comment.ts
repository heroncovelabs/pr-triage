// Sticky PR comment support.
//
// A triage comment is the Markdown summary from `renderTriageMarkdown`,
// prefixed with a hidden HTML marker so a later run can find and update its own
// comment instead of posting a new one. Output is kept within GitHub's comment
// body limit by dropping the lowest-ranked findings first.

import { renderTriageMarkdown } from "./render.js";
import type { TriageReport } from "./render.js";

export const COMMENT_MARKER = "<!-- pr-triage:comment -->";

/** GitHub rejects issue/PR comment bodies longer than this many characters. */
export const GITHUB_COMMENT_MAX_LENGTH = 65536;

const TRUNCATION_NOTICE = "\n\n_Comment truncated to fit GitHub's size limit._\n";

export interface FormatPrCommentOptions {
  /** Upper bound on findings rendered, before any size-based truncation. */
  maxFindings?: number;
  /** Maximum body length in UTF-16 code units; defaults to GitHub's limit. */
  maxLength?: number;
}

export interface IssueComment {
  id: number | string;
  body?: string | null;
}

export interface ExistingTriageComment {
  id: number | string;
  body: string;
}

function resolveMaxLength(maxLength: number | undefined): number {
  if (maxLength === undefined) return GITHUB_COMMENT_MAX_LENGTH;
  const minimum = COMMENT_MARKER.length + TRUNCATION_NOTICE.length;
  if (!Number.isInteger(maxLength) || maxLength < minimum) {
    throw new RangeError(`maxLength must be an integer >= ${minimum}, got ${maxLength}`);
  }
  return maxLength;
}

function render(report: TriageReport, maxFindings: number | undefined): string {
  return `${COMMENT_MARKER}\n${renderTriageMarkdown(report, { maxFindings })}`;
}

// Cuts `text` to at most `length` code units without splitting a surrogate pair.
function sliceSafely(text: string, length: number): string {
  const sliced = text.slice(0, length);
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

export function formatPrComment(report: TriageReport, options: FormatPrCommentOptions = {}): string {
  const maxLength = resolveMaxLength(options.maxLength);
  const full = render(report, options.maxFindings);
  if (full.length <= maxLength) return full;

  // Some findings must be hidden. Once the "not shown" note is present, the
  // body grows strictly with each extra finding, so binary-search the largest
  // count that fits.
  const total = Math.min(report.findings.length, options.maxFindings ?? Infinity);
  let best: string | null = null;
  let low = 0;
  let high = total - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = render(report, mid);
    if (candidate.length <= maxLength) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (best !== null) return best;

  // Even the header alone is too long (e.g. an enormous repo name): hard-cut.
  const minimal = render(report, 0);
  return sliceSafely(minimal, maxLength - TRUNCATION_NOTICE.length) + TRUNCATION_NOTICE;
}

// Returns the first comment (in the given order) that starts with the marker.
// Comments that merely quote the marker further down are ignored.
export function findExistingTriageComment(
  comments: readonly IssueComment[],
): ExistingTriageComment | null {
  for (const comment of comments) {
    const body = comment.body ?? "";
    if (body.trimStart().startsWith(COMMENT_MARKER)) {
      return { id: comment.id, body };
    }
  }
  return null;
}
