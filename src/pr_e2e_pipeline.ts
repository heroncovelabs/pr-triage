// End-to-end PR triage pipeline.
//
// Wires the sibling modules in a fixed order: redact -> parse -> classify ->
// build the triage report -> render the sticky PR comment, workflow
// annotations and SARIF -> post (or plan) the sticky comment. Every stage
// before posting is pure and deterministic; posting goes through
// `upsertStickyComment`, which is dry by default and only talks to GitHub
// when a target is given. Zero third-party runtime dependencies.

import { classifyFailure } from "./classify.js";
import type { FailureCategory } from "./classify.js";
import { upsertStickyComment } from "./github_api_commenter.js";
import type { FetchLike, StickyCommentResult } from "./github_api_commenter.js";
import { emitWorkflowAnnotations } from "./github_annotations.js";
import { buildTriageReport } from "./index.js";
import { parseCiLog } from "./parsers.js";
import type { ParsedFailure } from "./parsers.js";
import { renderPrComment } from "./pr_comment_renderer.js";
import { redactCiLog } from "./redact_log.js";
import { exportTriageSarif } from "./sarif_export.js";
import type { SarifExportLog } from "./sarif_export.js";
import type { FailureEcosystem, FailureFinding, TriageReport } from "./types.js";

/** The pull request the sticky comment belongs to. */
export interface PrTarget {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
  /** Defaults to `https://api.github.com`; set for GitHub Enterprise Server. */
  apiUrl?: string;
  /** Only reuse comments authored by this login (e.g. "github-actions[bot]"). */
  authorLogin?: string;
  maxPages?: number;
}

export interface PrE2ePipelineOptions {
  logText: string;
  /** Shown as "Verify locally" in the comment. */
  verifyCommand?: string | null;
  /** Recorded as the SARIF driver version. */
  toolVersion?: string;
  /** Cap on workflow annotations per level. */
  maxAnnotationsPerLevel?: number;
  /** Without a target nothing is sent to GitHub and `posting` is null. */
  target?: PrTarget;
  /** Defaults to true: existing comments are listed but none is created or edited. */
  dryRun?: boolean;
  fetch?: FetchLike;
}

export interface PrTriagedFailure {
  finding: FailureFinding;
  category: FailureCategory;
  /** Full (redacted) failure message, used for the annotation text. */
  message: string;
}

export interface PrE2ePipelineResult {
  redactedLog: string;
  redactionCount: number;
  /** One entry per parsed failure, in log order. */
  failures: PrTriagedFailure[];
  report: TriageReport;
  commentBody: string;
  annotations: string[];
  sarif: SarifExportLog;
  sarifJson: string;
  posting: StickyCommentResult | null;
}

function ecosystemFor(runner: ParsedFailure["runner"]): FailureEcosystem {
  return runner === "vitest" || runner === "jest" || runner === "pytest" ? runner : "unknown";
}

function firstNonEmptyLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

function triage(parsed: ParsedFailure): PrTriagedFailure {
  const testName = parsed.testName.trim() === "" ? null : parsed.testName;
  const classification = classifyFailure(testName === null ? parsed.message : `${testName}\n${parsed.message}`);
  return {
    finding: {
      ecosystem: ecosystemFor(parsed.runner),
      file: parsed.filePath,
      line: null,
      testName,
      summary: firstNonEmptyLine(parsed.message),
    },
    category: classification.category,
    message: parsed.message.trim(),
  };
}

/**
 * Runs the whole pipeline over one CI log. Logs without recognized failures
 * produce an all-clear comment, no annotations and an empty SARIF run.
 */
export async function runPrE2ePipeline(options: PrE2ePipelineOptions): Promise<PrE2ePipelineResult> {
  if (options.dryRun === false && options.target === undefined) {
    throw new TypeError("live posting (dryRun: false) requires a target");
  }
  const { redacted, redactionCount } = redactCiLog(options.logText);
  const failures = parseCiLog(redacted).map(triage);
  const report = buildTriageReport(
    failures.map((failure) => failure.finding),
    options.verifyCommand ?? null,
  );

  const commentBody = renderPrComment(report);
  const annotations = emitWorkflowAnnotations(
    failures.map(({ finding, category, message }) => ({
      category,
      file: finding.file,
      testName: finding.testName,
      message,
    })),
    { maxPerLevel: options.maxAnnotationsPerLevel },
  );
  const sarifOptions = options.toolVersion === undefined ? {} : { toolVersion: options.toolVersion };
  const sarif = exportTriageSarif(report, sarifOptions);
  const sarifJson = JSON.stringify(sarif, null, 2) + "\n";

  const posting =
    options.target === undefined
      ? null
      : await upsertStickyComment({
          ...options.target,
          body: commentBody,
          dryRun: options.dryRun ?? true,
          fetch: options.fetch,
        });

  return {
    redactedLog: redacted,
    redactionCount,
    failures,
    report,
    commentBody,
    annotations,
    sarif,
    sarifJson,
    posting,
  };
}
