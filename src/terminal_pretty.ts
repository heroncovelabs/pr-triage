// Human-scannable terminal rendering of a triage report.
//
// Failures are grouped by file, each with a `file:line` pointer, followed by
// the commands to re-run to verify a fix. Zero runtime dependencies and fully
// deterministic: the same report always renders to the same string, regardless
// of input finding order. Colour is opt-in so plain output stays pipe-safe.

import type { FailureEcosystem, FailureFinding, TriageReport } from "./types.js";

export interface TerminalTriageOptions {
  color?: boolean;
  maxItems?: number;
}

const NO_FILE_GROUP = "(no file)";
const ECOSYSTEM_ORDER: readonly FailureEcosystem[] = ["vitest", "jest", "pytest", "tsc", "eslint", "unknown"];

const ANSI = {
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  cyan: "\u001b[36m",
  reset: "\u001b[0m",
} as const;

type Style = (text: string) => string;

interface Palette {
  bold: Style;
  dim: Style;
  red: Style;
  green: Style;
  cyan: Style;
}

function makePalette(color: boolean): Palette {
  const style = (code: string): Style => (color ? (text) => `${code}${text}${ANSI.reset}` : (text) => text);
  return {
    bold: style(ANSI.bold),
    dim: style(ANSI.dim),
    red: style(ANSI.red),
    green: style(ANSI.green),
    cyan: style(ANSI.cyan),
  };
}

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Findings without a file sort last; within a file, by line, test name and summary.
function compareFindings(a: FailureFinding, b: FailureFinding): number {
  return (
    Number(a.file === null) - Number(b.file === null) ||
    compareStrings(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.testName ?? "", b.testName ?? "") ||
    compareStrings(a.summary, b.summary)
  );
}

// Removes terminal escape sequences and other control characters from
// untrusted log text so it cannot restyle or corrupt the rendered output.
function sanitize(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function resolveLimit(maxItems: number | undefined): number {
  if (maxItems === undefined) return Infinity;
  if (!Number.isInteger(maxItems) || maxItems < 0) {
    throw new RangeError(`maxItems must be a non-negative integer, got ${maxItems}`);
  }
  return maxItems;
}

function formatPointer(finding: FailureFinding): string | null {
  if (finding.file === null) return null;
  const file = sanitize(finding.file);
  return finding.line === null ? file : `${file}:${finding.line}`;
}

function formatFinding(finding: FailureFinding, palette: Palette): string[] {
  const head: string[] = [palette.red("✖")];
  const pointer = formatPointer(finding);
  if (pointer !== null) head.push(palette.cyan(pointer));
  if (finding.testName !== null) head.push(palette.bold(sanitize(finding.testName)));
  const summaryLines = sanitize(finding.summary).split("\n").filter((line) => line.trim() !== "");
  if (head.length === 1) {
    // Nothing to point at: the summary itself becomes the headline.
    head.push(summaryLines.shift() ?? "");
  }
  return [`  ${head.join(" ")}`, ...summaryLines.map((line) => `    ${palette.dim(line)}`)];
}

// Single-quotes an argument for POSIX shells when it holds anything unusual.
function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

function rerunCommand(ecosystem: FailureEcosystem, files: readonly string[]): string | null {
  const args = files.map(shellQuote).join(" ");
  switch (ecosystem) {
    case "vitest":
      return `npx vitest run ${args}`.trimEnd();
    case "jest":
      return `npx jest ${args}`.trimEnd();
    case "pytest":
      return `python -m pytest ${args}`.trimEnd();
    case "tsc":
      return "npx tsc --noEmit";
    case "eslint":
      return files.length > 0 ? `npx eslint ${args}` : "npx eslint .";
    case "unknown":
      return null;
  }
}

// The report's own suggestion wins; otherwise derive one re-run per ecosystem
// covering the files that failed under it.
function verifyCommands(report: TriageReport, findings: readonly FailureFinding[]): string[] {
  if (report.suggestedVerifyCommand !== null && report.suggestedVerifyCommand.trim() !== "") {
    return [sanitize(report.suggestedVerifyCommand).trim()];
  }
  const commands: string[] = [];
  for (const ecosystem of ECOSYSTEM_ORDER) {
    const owned = findings.filter((finding) => finding.ecosystem === ecosystem);
    if (owned.length === 0) continue;
    const files = [...new Set(owned.flatMap((finding) => (finding.file === null ? [] : [finding.file])))];
    const command = rerunCommand(ecosystem, files.sort(compareStrings));
    if (command !== null) commands.push(sanitize(command));
  }
  return commands;
}

export function formatTerminalTriage(report: TriageReport, options: TerminalTriageOptions = {}): string {
  const limit = resolveLimit(options.maxItems);
  const palette = makePalette(options.color ?? false);
  const sorted = [...report.findings].sort(compareFindings);
  const ecosystemTag = palette.dim(`[${report.ecosystem}]`);
  const lines: string[] = [];

  if (sorted.length === 0) {
    lines.push(`${palette.green("✔ No failures found")} ${ecosystemTag}`);
  } else {
    const fileCount = new Set(sorted.flatMap((finding) => (finding.file === null ? [] : [finding.file]))).size;
    const headline = `✖ ${plural(sorted.length, "failure")} in ${plural(fileCount, "file")}`;
    lines.push(`${palette.bold(palette.red(headline))} ${ecosystemTag}`);

    const shown = sorted.slice(0, limit);
    let currentGroup: string | null = null;
    for (const finding of shown) {
      const group = finding.file === null ? NO_FILE_GROUP : sanitize(finding.file);
      if (group !== currentGroup) {
        currentGroup = group;
        const total = sorted.filter((f) => f.file === finding.file).length;
        lines.push("", `${palette.bold(group)} ${palette.dim(`(${plural(total, "failure")})`)}`);
      }
      lines.push(...formatFinding(finding, palette));
    }

    const hidden = sorted.length - shown.length;
    if (hidden > 0) {
      lines.push(
        "",
        palette.dim(`… ${plural(hidden, "more failure")} not shown (showing ${shown.length} of ${sorted.length})`),
      );
    }
  }

  const commands = verifyCommands(report, sorted);
  if (commands.length > 0) {
    lines.push("", palette.bold("Next steps:"), ...commands.map((command) => `  ${palette.dim("$")} ${command}`));
  }
  return lines.join("\n") + "\n";
}
