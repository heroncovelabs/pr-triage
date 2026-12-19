// Slack incoming-webhook adapter: renders a triaged PR regression alert as a
// Block Kit JSON payload.
//
// Zero runtime dependencies and no network access: the caller POSTs the
// returned payload. Every piece of text taken from the report or the options
// is passed through `redactCiLog` first, then escaped for Slack mrkdwn and
// truncated so the payload always stays inside Slack's documented limits
// (header 150 chars, section text 3000 chars, 50 blocks per message).

import { redactCiLog } from "./redact_log.js";
import type { FailureFinding, TriageReport } from "./types.js";

export const SLACK_HEADER_MAX_CHARS = 150;
export const SLACK_SECTION_MAX_CHARS = 3000;
export const SLACK_CONTEXT_MAX_CHARS = 2000;
export const SLACK_FALLBACK_MAX_CHARS = 3000;
export const SLACK_MAX_FINDINGS = 40;
export const DEFAULT_MAX_FINDINGS = 10;
const ELLIPSIS = "…";

export interface SlackAlertOptions {
  /** Repository slug, e.g. "octo/app". */
  repository?: string;
  /** Pull request number shown in the header. */
  pullNumber?: number;
  /** Pull request web URL; only http(s) URLs are linked. */
  pullUrl?: string;
  /** CI run web URL; only http(s) URLs are linked. */
  runUrl?: string;
  /** Findings listed before collapsing the rest; clamped to [0, SLACK_MAX_FINDINGS]. */
  maxFindings?: number;
}

export interface SlackTextObject {
  type: "plain_text" | "mrkdwn";
  text: string;
}

export type SlackBlock =
  | { type: "header"; text: SlackTextObject }
  | { type: "section"; text: SlackTextObject }
  | { type: "context"; elements: SlackTextObject[] }
  | { type: "divider" };

export interface SlackWebhookPayload {
  /** Notification fallback shown where blocks are not rendered. */
  text: string;
  blocks: SlackBlock[];
}

function redact(text: string): string {
  return redactCiLog(text).redacted;
}

// Slack mrkdwn only requires &, < and > to be escaped.
function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Cuts on code points so surrogate pairs survive, and drops a trailing partial
// HTML entity (e.g. "&am") left behind by cutting escaped text.
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > maxChars - ELLIPSIS.length) break;
    out += ch;
  }
  return out.replace(/&[a-z]*$/, "") + ELLIPSIS;
}

function mrkdwn(text: string, maxChars: number): SlackTextObject {
  return { type: "mrkdwn", text: truncateText(text, maxChars) };
}

function httpUrl(url: string | undefined): string | null {
  if (url === undefined) return null;
  const trimmed = url.trim();
  if (!/^https?:\/\/[^\s<>|]+$/i.test(trimmed)) return null;
  // A URL carrying credentials is not linked at all rather than half-redacted.
  return redact(trimmed) === trimmed ? trimmed : null;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function clampFindings(maxFindings: number | undefined): number {
  if (maxFindings === undefined || !Number.isFinite(maxFindings)) return DEFAULT_MAX_FINDINGS;
  return Math.min(SLACK_MAX_FINDINGS, Math.max(0, Math.floor(maxFindings)));
}

function headline(report: TriageReport, options: SlackAlertOptions): string {
  const target = [
    options.repository === undefined ? null : redact(options.repository.trim()),
    options.pullNumber === undefined ? null : `#${options.pullNumber}`,
  ].filter((part): part is string => part !== null && part !== "");
  const where = target.length === 0 ? "" : ` in ${target.join(" ")}`;
  if (report.findings.length === 0) return `PR regression check passed${where}`;
  return `PR regression${where}: ${plural(report.findings.length, "failure")} (${report.ecosystem})`;
}

function location(finding: FailureFinding): string {
  if (finding.file === null) return "(unknown location)";
  return finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
}

function findingBlock(finding: FailureFinding): SlackBlock {
  const title = `*${escapeMrkdwn(redact(location(finding)))}*`;
  const test = finding.testName === null ? "" : ` — ${escapeMrkdwn(redact(finding.testName))}`;
  const summary = escapeMrkdwn(redact(finding.summary.trim())).replace(/\n/g, "\n>");
  return { type: "section", text: mrkdwn(`${title}${test}\n>${summary}`, SLACK_SECTION_MAX_CHARS) };
}

export function formatSlackAlert(report: TriageReport, options: SlackAlertOptions = {}): SlackWebhookPayload {
  const title = headline(report, options);
  const blocks: SlackBlock[] = [
    { type: "header", text: { type: "plain_text", text: truncateText(title, SLACK_HEADER_MAX_CHARS) } },
  ];

  const shown = report.findings.slice(0, clampFindings(options.maxFindings));
  for (const finding of shown) blocks.push(findingBlock(finding));

  const hidden = report.findings.length - shown.length;
  if (hidden > 0) {
    blocks.push({ type: "context", elements: [mrkdwn(`…and ${plural(hidden, "more finding")} not shown`, SLACK_CONTEXT_MAX_CHARS)] });
  }

  if (report.suggestedVerifyCommand !== null && report.findings.length > 0) {
    const command = escapeMrkdwn(redact(report.suggestedVerifyCommand)).replace(/`/g, "'");
    blocks.push({ type: "context", elements: [mrkdwn(`Verify with: \`${command}\``, SLACK_CONTEXT_MAX_CHARS)] });
  }

  const links = [
    [httpUrl(options.pullUrl), "View pull request"],
    [httpUrl(options.runUrl), "View CI run"],
  ]
    .filter(([url]) => url !== null)
    .map(([url, label]) => `<${url}|${label}>`);
  if (links.length > 0) {
    blocks.push({ type: "context", elements: [mrkdwn(links.join(" · "), SLACK_CONTEXT_MAX_CHARS)] });
  }

  // The fallback text is rendered as mrkdwn, unlike the plain_text header.
  return { text: truncateText(escapeMrkdwn(title), SLACK_FALLBACK_MAX_CHARS), blocks };
}

/** Serializes the payload as the JSON body for a Slack incoming webhook POST. */
export function serializeSlackPayload(payload: SlackWebhookPayload): string {
  return JSON.stringify(payload);
}
