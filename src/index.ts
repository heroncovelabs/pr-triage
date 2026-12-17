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
