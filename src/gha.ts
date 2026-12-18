// GitHub Actions output: `::error`/`::warning` workflow commands and a
// step-summary Markdown table.
//
// Zero runtime dependencies. Values are escaped the same way as
// @actions/core so a hostile log line cannot terminate a command early or
// inject a second one: messages escape `%`, CR and LF; properties additionally
// escape `:` and `,`.

import type { FailureCategory } from "./classify.js";
import type { FailureFinding, TriageReport } from "./types.js";

export type GhaLevel = "error" | "warning";

export interface GhaFailureRecord {
  category?: FailureCategory | string | null;
  // Overrides the level derived from `category`.
  level?: GhaLevel;
  message: string;
  file?: string | null;
  // Accepted as an alias of `file` so `ParsedFailure` records can be passed directly.
  filePath?: string | null;
  line?: number | null;
  testName?: string | null;
}

const DEFAULT_MESSAGE = "CI failure";
const SUMMARY_TITLE = "## PR Triage";
const ALL_CLEAR = "✅ No failures found.";

// Matches the SARIF rule levels: failures caused by the change are errors,
// environmental or unknown ones are warnings.
const ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

function escapeData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function levelFor(failure: GhaFailureRecord): GhaLevel {
  if (failure.level !== undefined) return failure.level;
  return ERROR_CATEGORIES.has(failure.category ?? "") ? "error" : "warning";
}

function isValidLine(line: number | null | undefined): line is number {
  return typeof line === "number" && Number.isInteger(line) && line >= 1;
}

function formatCommand(failure: GhaFailureRecord): string {
  const properties: string[] = [];
  const file = trimmed(failure.file ?? failure.filePath);
  if (file !== "") {
    properties.push(`file=${escapeProperty(file)}`);
    if (isValidLine(failure.line)) properties.push(`line=${failure.line}`);
  }
  const title = trimmed(failure.testName);
  if (title !== "") properties.push(`title=${escapeProperty(title)}`);

  const message = trimmed(failure.message) || DEFAULT_MESSAGE;
  const head = properties.length > 0 ? `${levelFor(failure)} ${properties.join(",")}` : levelFor(failure);
  return `::${head}::${escapeData(message)}`;
}

/** Formats one GitHub Actions annotation command per failure, in input order. */
export function formatGhaWorkflowCommands(failures: readonly GhaFailureRecord[]): string[] {
  return failures.map(formatCommand);
}

// Escapes text for a single GFM table cell: Markdown/HTML metacharacters are
// backslash-escaped in a single pass and line breaks become `<br>`.
function escapeCell(text: string): string {
  return text
    .replace(/[\\`*_[\]<>|~]/g, "\\$&")
    .replace(/\r\n?|\n/g, "<br>");
}

function formatLocation(finding: FailureFinding): string {
  if (finding.file === null || finding.file === "") return "-";
  const location = isValidLine(finding.line) ? `${finding.file}:${finding.line}` : finding.file;
  return escapeCell(location);
}

// Longest backtick run in the command plus one, so the fence cannot be closed early.
function codeFence(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(longest + 1);
}

/** Renders a concise Markdown summary suitable for `$GITHUB_STEP_SUMMARY`. */
export function renderGhaStepSummary(report: TriageReport): string {
  const lines: string[] = [SUMMARY_TITLE, ""];
  const count = report.findings.length;
  if (count === 0) {
    lines.push(ALL_CLEAR);
  } else {
    lines.push(
      `**${count} ${count === 1 ? "failure" : "failures"}** (${escapeCell(report.ecosystem)})`,
      "",
      "| Location | Test | Summary |",
      "| --- | --- | --- |",
    );
    for (const finding of report.findings) {
      const test = trimmed(finding.testName);
      lines.push(
        `| ${formatLocation(finding)} | ${test === "" ? "-" : escapeCell(test)} | ${escapeCell(finding.summary.trim())} |`,
      );
    }
  }

  const verify = trimmed(report.suggestedVerifyCommand);
  if (verify !== "") {
    const fence = codeFence(verify);
    lines.push("", "Verify locally:", "", `${fence}sh`, verify, fence);
  }
  return lines.join("\n") + "\n";
}
