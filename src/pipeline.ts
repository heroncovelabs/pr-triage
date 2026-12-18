// End-to-end CI triage pipeline.
//
// Wires the sibling modules in a fixed order: redact -> parse -> classify ->
// deduplicate -> correlate -> rank severity -> match CODEOWNERS -> advise retry
// -> render Markdown and SARIF. Every stage is deterministic given its input,
// inputs are never mutated, and the only clock read is the documented ignore
// rule expiry default.

import { classifyFailure } from "./classify.js";
import type { ClassificationResult } from "./classify.js";
import { correlateFailures } from "./correlate.js";
import type { ChangedFile, CorrelatedFailure } from "./correlate.js";
import { deduplicateFailures, fingerprintFailure } from "./dedup.js";
import type { DeduplicatedFailure, MatrixFailure } from "./dedup.js";
import { parseUnifiedDiffStats } from "./diff_stats.js";
import type { HistoryRun } from "./history.js";
import { applyIgnoreRules, parseIgnoreConfig } from "./ignore_rules.js";
import type { IgnoreRule, IgnoredFailure } from "./ignore_rules.js";
import { matchCodeowners, parseCodeowners } from "./owners.js";
import type { CodeownersRule } from "./owners.js";
import { parseCiLog } from "./parsers.js";
import type { ParsedFailure } from "./parsers.js";
import { redactCiLog } from "./redact_log.js";
import type { RedactionResult } from "./redact_log.js";
import { renderTriageJson, renderTriageMarkdown } from "./render.js";
import type { TriageFinding, TriageReport } from "./render.js";
import { adviseRetry } from "./retry_advice.js";
import type { RetryAdvice } from "./retry_advice.js";
import { buildSarifLog, serializeSarifLog } from "./sarif.js";
import type { SarifLog } from "./sarif.js";
import { rankFailureSeverity, sortFailuresBySeverity } from "./severity.js";
import type { SeverityScore } from "./severity.js";
import type { FailureEcosystem, FailureFinding } from "./types.js";

export interface FullTriageInput {
  logText: string;
  diffText?: string;
  codeownersText?: string;
  ignoreText?: string;
  history?: HistoryRun[];
  /** Reference time for ignore-rule expiry; defaults to new Date(). */
  now?: Date;
}

export interface TriagedFinding extends TriageFinding {
  runner: ParsedFailure["runner"] | "unknown";
  ecosystem: FailureEcosystem;
  testName: string | null;
  message: string;
  classification: ClassificationResult;
  fingerprint: string;
  occurrences: number;
  jobNames: string[];
  severity: SeverityScore;
  correlation: CorrelatedFailure;
  owners: string[];
  ignored: boolean;
  ignoreRule: IgnoreRule | null;
  failure: FailureFinding;
}

export interface OwnerMatch {
  failureId: string;
  file: string | null;
  owners: string[];
}

export interface FullTriageResult {
  redactedLog: string;
  /** Alias of `redactedLog`. */
  redacted: string;
  redactionCount: number;
  redaction: RedactionResult;
  parsedFailures: ParsedFailure[];
  /** Alias of `parsedFailures`. */
  parsed: ParsedFailure[];
  /** One entry per parsed failure, parse order (empty for the fallback draft). */
  parsedClassifications: ClassificationResult[];
  /** Classify-stage output: one entry per parsed failure, or one fallback entry. */
  classifications: ClassificationResult[];
  /** One entry per deduplicated failure, dedup order. */
  deduplicatedClassifications: ClassificationResult[];
  deduplicated: DeduplicatedFailure[];
  /** Alias of `deduplicated`. */
  deduplicatedFailures: DeduplicatedFailure[];
  /** Alias of `deduplicated`. */
  deduped: DeduplicatedFailure[];
  changedFiles: ChangedFile[];
  /** One entry per deduplicated failure, `correlateFailures` order. */
  correlations: CorrelatedFailure[];
  ignored: IgnoredFailure[];
  ignoredFindings: TriagedFinding[];
  /** All deduplicated failures, including ignored ones, dedup order. */
  failures: TriagedFinding[];
  /** Kept (non-ignored) failures, dedup first-occurrence order. */
  findings: TriagedFinding[];
  /** Kept findings, most severe first. */
  rankedFindings: TriagedFinding[];
  /** Aligned with `findings`. */
  severities: SeverityScore[];
  /** Aligned with `findings`. */
  owners: string[][];
  /** Aligned with `findings`. */
  ownerMatches: OwnerMatch[];
  codeownersRules: CodeownersRule[];
  retry: RetryAdvice;
  /** Alias of `retry`. */
  retryAdvice: RetryAdvice;
  report: TriageReport;
  markdown: string;
  json: string;
  sarif: SarifLog;
  /** Alias of `sarif`. */
  sarifLog: SarifLog;
  sarifJson: string;
}

// A per-runner draft before deduplication: the parsed location plus the
// derived finding, classification and summary used by every later stage.
interface Draft {
  runner: ParsedFailure["runner"] | "unknown";
  file: string | null;
  testName: string | null;
  message: string;
  summary: string;
  ecosystem: FailureEcosystem;
  classification: ClassificationResult;
  finding: FailureFinding;
  matrix: MatrixFailure;
}

const UNRELATED_CORRELATION_REASON = "Failure has no associated file.";

function mapRunnerToEcosystem(runner: ParsedFailure["runner"]): FailureEcosystem {
  switch (runner) {
    case "vitest":
      return "vitest";
    case "jest":
      return "jest";
    case "pytest":
      return "pytest";
    case "go":
    case "cargo":
      return "unknown";
  }
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trim() !== "") return line;
  }
  return "";
}

function buildDraft(parsed: ParsedFailure): Draft {
  const testName = parsed.testName === "" ? null : parsed.testName;
  const classification = classifyFailure(
    testName === null ? parsed.message : `${testName}\n${parsed.message}`,
  );

  const firstLine = firstNonEmptyLine(parsed.message);
  let summary: string;
  if (firstLine.trim() !== "") {
    const line = firstLine.trim();
    summary = testName === null ? line : `${testName}: ${line}`;
  } else {
    summary = testName ?? "";
  }

  const ecosystem = mapRunnerToEcosystem(parsed.runner);
  const finding: FailureFinding = {
    ecosystem,
    file: parsed.filePath,
    line: null,
    testName,
    summary,
  };

  return {
    runner: parsed.runner,
    file: parsed.filePath,
    testName,
    message: parsed.message,
    summary,
    ecosystem,
    classification,
    finding,
    matrix: {
      jobName: parsed.runner,
      file: parsed.filePath,
      line: null,
      testName,
      message: parsed.message,
    },
  };
}

function inferFallbackEcosystem(redactedLog: string): FailureEcosystem {
  if (/\beslint\b/i.test(redactedLog)) return "eslint";
  if (/\berror TS\d+/i.test(redactedLog) || /\b(?:tsc|typescript)\b/i.test(redactedLog)) {
    return "tsc";
  }
  return "unknown";
}

// With no structured failures, fall back to a single draft built from the
// lines the classifier matched in the whole log.
function buildFallbackDraft(redactedLog: string): Draft | null {
  const classification = classifyFailure(redactedLog);
  if (classification.matchedLines.length === 0) return null;

  const message = classification.matchedLines.join("\n");
  const summary = firstNonEmptyLine(message).trim();
  const ecosystem = inferFallbackEcosystem(redactedLog);
  const finding: FailureFinding = {
    ecosystem,
    file: null,
    line: null,
    testName: null,
    summary,
  };

  return {
    runner: "unknown",
    file: null,
    testName: null,
    message,
    summary,
    ecosystem,
    classification,
    finding,
    matrix: {
      jobName: "unknown",
      file: null,
      line: null,
      testName: null,
      message,
    },
  };
}

function cleanDiffPath(raw: string, prefixes: readonly string[]): string | null {
  let path = raw.split("\t")[0].trim();
  if (path === "" || path === "/dev/null") return null;
  for (const prefix of prefixes) {
    if (path.startsWith(prefix)) {
      path = path.slice(prefix.length);
      break;
    }
  }
  return path === "" ? null : path;
}

// Lenient path recovery for diffs `parseUnifiedDiffStats` rejects or does not
// recognize, and for plain lists of changed files.
function extractChangedPaths(diffText: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const add = (path: string | null): void => {
    if (path === null || seen.has(path)) return;
    seen.add(path);
    paths.push(path);
  };

  const lines = diffText.split(/\r?\n/);
  let hasMarkers = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      hasMarkers = true;
      const newRaw = line.slice("diff --git ".length).split(" b/").pop() ?? "";
      add(cleanDiffPath(`b/${newRaw}`, ["b/"]));
    } else if (line.startsWith("+++ ")) {
      hasMarkers = true;
      add(cleanDiffPath(line.slice(4), ["b/"]));
    } else if (line.startsWith("--- ")) {
      hasMarkers = true;
      add(cleanDiffPath(line.slice(4), ["a/"]));
    }
  }

  if (hasMarkers) return paths;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed !== "") add(trimmed);
  }
  return paths;
}

function parseChangedFiles(diffText: string | undefined): ChangedFile[] {
  if (diffText === undefined || diffText.trim() === "") return [];

  try {
    const stats = parseUnifiedDiffStats(diffText);
    if (stats.files.length > 0) {
      return stats.files.map((file) => ({
        path: file.path,
        status: file.status,
        additions: file.added,
        deletions: file.deleted,
      }));
    }
  } catch {
    // Malformed diff: fall through to the lenient path extraction.
  }

  return extractChangedPaths(diffText).map((path) => ({ path }));
}

function fallbackCorrelation(failureId: string): CorrelatedFailure {
  return {
    failureId,
    matchedFiles: [],
    score: 0,
    relation: "unrelated",
    reason: UNRELATED_CORRELATION_REASON,
  };
}

export function runFullTriagePipeline(input: FullTriageInput): FullTriageResult {
  const redaction = redactCiLog(input.logText);
  const redactedLog = redaction.redacted;

  const parsedFailures = parseCiLog(redactedLog);
  let drafts = parsedFailures.map(buildDraft);
  if (drafts.length === 0) {
    const fallback = buildFallbackDraft(redactedLog);
    drafts = fallback === null ? [] : [fallback];
  }
  const classifications = drafts.map((draft) => draft.classification);
  // With parsed failures `drafts` is index-aligned; the fallback has none.
  const parsedClassifications = parsedFailures.map(
    (_, index) => drafts[index].classification,
  );

  // Map each draft back to its deduplicated group so first-occurrence data and
  // classifications survive collapsing.
  const firstDraftByFingerprint = new Map<string, Draft>();
  for (const draft of drafts) {
    const fingerprint = fingerprintFailure(draft.matrix);
    if (!firstDraftByFingerprint.has(fingerprint)) {
      firstDraftByFingerprint.set(fingerprint, draft);
    }
  }
  const deduplicated = deduplicateFailures(drafts.map((draft) => draft.matrix));

  const ids = deduplicated.map((_, index) => `F${index + 1}`);

  const changedFiles = parseChangedFiles(input.diffText);
  const correlations = correlateFailures(
    deduplicated.map((group, index) => {
      const draft = firstDraftByFingerprint.get(group.fingerprint);
      const entry: { id: string; file?: string; message: string; category?: string } = {
        id: ids[index],
        message: draft?.summary ?? group.message,
      };
      const file = draft?.file ?? group.file;
      if (file !== null) entry.file = file;
      if (draft !== undefined) entry.category = draft.classification.category;
      return entry;
    }),
    changedFiles,
  );
  const correlationById = new Map<string, CorrelatedFailure>();
  for (const correlation of correlations) {
    correlationById.set(correlation.failureId, correlation);
  }

  const codeownersRules = input.codeownersText
    ? parseCodeowners(input.codeownersText)
    : [];

  const failures: TriagedFinding[] = [];
  ids.forEach((id, index) => {
    const group = deduplicated[index];
    const draft = firstDraftByFingerprint.get(group.fingerprint);
    if (draft === undefined) return;
    const correlation = correlationById.get(id) ?? fallbackCorrelation(id);
    const owners = draft.finding.file === null ? [] : matchCodeowners(draft.finding.file, codeownersRules);
    const finding: TriagedFinding = {
      id,
      category: draft.classification.category,
      confidence: draft.classification.confidence,
      summary: draft.summary,
      relatedFiles: [...correlation.matchedFiles],
      runner: draft.runner,
      ecosystem: draft.ecosystem,
      testName: draft.testName,
      message: draft.message,
      classification: draft.classification,
      fingerprint: group.fingerprint,
      occurrences: group.occurrences,
      jobNames: [...group.jobNames],
      severity: rankFailureSeverity(draft.finding),
      correlation,
      owners,
      ignored: false,
      ignoreRule: null,
      failure: draft.finding,
    };
    if (draft.finding.file !== null) finding.file = draft.finding.file;
    if (draft.finding.line !== null) finding.line = draft.finding.line;
    failures.push(finding);
  });

  const ignoreRules = input.ignoreText ? parseIgnoreConfig(input.ignoreText) : [];
  const ignoreResult = applyIgnoreRules(
    failures.map((finding) => finding.failure),
    ignoreRules,
    input.now ? { now: input.now } : {},
  );
  const ruleByFailure = new Map<FailureFinding, IgnoreRule>();
  for (const entry of ignoreResult.ignored) {
    ruleByFailure.set(entry.failure, entry.rule);
  }
  for (const finding of failures) {
    const rule = ruleByFailure.get(finding.failure);
    finding.ignored = rule !== undefined;
    finding.ignoreRule = rule ?? null;
  }

  const findings = failures.filter((finding) => !finding.ignored);
  const ignoredFindings = failures.filter((finding) => finding.ignored);

  const findingByFailure = new Map<FailureFinding, TriagedFinding>();
  for (const finding of findings) findingByFailure.set(finding.failure, finding);
  const rankedFindings = sortFailuresBySeverity(findings.map((finding) => finding.failure))
    .map((failure) => findingByFailure.get(failure))
    .filter((finding): finding is TriagedFinding => finding !== undefined);

  const severities = findings.map((finding) => finding.severity);
  const ownerMatrix = findings.map((finding) => finding.owners);
  const ownerMatches: OwnerMatch[] = findings.map((finding) => ({
    failureId: finding.id,
    file: finding.failure.file,
    owners: [...finding.owners],
  }));

  const retry = adviseRetry(
    findings.map((finding) => {
      const testId = finding.testName ?? undefined;
      const entry: { testId?: string; message: string } = {
        message: finding.testName === null ? finding.message : `${finding.testName}\n${finding.message}`,
      };
      if (testId !== undefined) entry.testId = testId;
      return entry;
    }),
    input.history ?? [],
  );

  const report: TriageReport = { findings };
  const markdown = renderTriageMarkdown(report);
  const json = renderTriageJson(report);
  const sarif = buildSarifLog(
    findings.map((finding) => ({
      category: finding.category,
      message: finding.message,
      file: finding.failure.file,
      line: finding.failure.line,
      testName: finding.testName,
    })),
  );

  return {
    redactedLog,
    redacted: redactedLog,
    redactionCount: redaction.redactionCount,
    redaction,
    parsedFailures,
    parsed: parsedFailures,
    parsedClassifications,
    classifications,
    deduplicatedClassifications: failures.map((finding) => finding.classification),
    deduplicated,
    deduplicatedFailures: deduplicated,
    deduped: deduplicated,
    changedFiles,
    correlations,
    ignored: ignoreResult.ignored,
    ignoredFindings,
    failures,
    findings,
    rankedFindings,
    severities,
    owners: ownerMatrix,
    ownerMatches,
    codeownersRules,
    retry,
    retryAdvice: retry,
    report,
    markdown,
    json,
    sarif,
    sarifLog: sarif,
    sarifJson: serializeSarifLog(sarif),
  };
}
