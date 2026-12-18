import type { FailureFinding, TriageReport } from "./types.js";

export type { FailureEcosystem, FailureFinding, TriageReport } from "./types.js";

export function normalizeLogText(raw: string): string {
  // Strip ANSI escape codes and normalize CRLF to LF deterministically.
  return raw
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r\n?/g, "\n");
}

export function buildTriageReport(
  findings: FailureFinding[],
  suggestedVerifyCommand: string | null = null,
): TriageReport {
  const sorted = [...findings].sort((a, b) => {
    const fileCmp = (a.file ?? "").localeCompare(b.file ?? "");
    if (fileCmp !== 0) return fileCmp;
    const lineCmp = (a.line ?? 0) - (b.line ?? 0);
    if (lineCmp !== 0) return lineCmp;
    return a.summary.localeCompare(b.summary);
  });
  return {
    schemaVersion: "0.1",
    ecosystem: sorted[0]?.ecosystem ?? "unknown",
    findings: sorted,
    suggestedVerifyCommand,
  };
}

export { parseCiLog } from "./parsers.js";
export type { ParsedFailure } from "./parsers.js";
export { classifyFailure } from "./classify.js";
export type { ClassificationResult, FailureCategory } from "./classify.js";
export { correlateFailures } from "./correlate.js";
export type { ChangedFile, CorrelatedFailure, FailureInput } from "./correlate.js";
export { renderTriageJson, renderTriageMarkdown } from "./render.js";
export type { RenderMarkdownOptions, TriageFinding, TriageReport as RenderedTriageReport } from "./render.js";
export { assessAgainstHistory } from "./history.js";
export type { FlakeAssessment, HistoryRun } from "./history.js";
export { buildSarifLog, normalizeArtifactUri, serializeSarifLog } from "./sarif.js";
export type {
  BuildSarifOptions,
  SarifFailureRecord,
  SarifLevel,
  SarifLocation,
  SarifLog,
  SarifResult,
  SarifRule,
} from "./sarif.js";
export {
  buildFindings,
  defaultIo,
  EXIT_FAILURES,
  EXIT_OK,
  EXIT_USAGE,
  parseArgs,
  runCli,
  USAGE,
} from "./cli.js";
export type { CliIo, CliOptions, OutputFormat } from "./cli.js";
