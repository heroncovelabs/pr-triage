// Every artifact a GitHub Action step needs from one pipeline result: Checks
// API annotations, a `$GITHUB_STEP_SUMMARY` document, a sticky PR comment, a
// SARIF log for code scanning, and the step's exit code.
//
// Zero runtime dependencies: this module only composes the existing emitters,
// feeding each the failures in one canonical order, so the same pipeline
// result always produces byte-identical outputs regardless of input order.

import { buildCheckRunAnnotations } from "./annotations.js";
import type { CheckRunAnnotation } from "./annotations.js";
import type { FailureCategory } from "./classify.js";
import { EXIT_FAILURES, EXIT_OK } from "./cli.js";
import { formatPrComment } from "./comment.js";
import { renderGhaStepSummary } from "./gha.js";
import type { TriageFinding } from "./render.js";
import { buildSarifLog, serializeSarifLog } from "./sarif.js";
import type { FailureEcosystem, FailureFinding } from "./types.js";

export type { CheckRunAnnotation } from "./annotations.js";

export interface GithubActionFailure {
  category?: FailureCategory | string | null;
  message: string;
  file?: string | null;
  // Accepted as an alias of `file` so `ParsedFailure` records can be passed directly.
  filePath?: string | null;
  line?: number | null;
  endLine?: number | null;
  testName?: string | null;
  /** Classifier confidence in [0, 1]; rendered as "n/a" in the PR comment when absent. */
  confidence?: number | null;
}

export interface GithubActionPipelineResult {
  failures: readonly GithubActionFailure[];
  ecosystem?: FailureEcosystem;
  suggestedVerifyCommand?: string | null;
  repo?: string;
  prNumber?: number;
  commitSha?: string;
  toolVersion?: string;
}

/**
 * Which failures make the step fail: `any` failure, only `error`-level ones
 * (caused by the change, as opposed to environmental or unclassified), or
 * `never`.
 */
export type GithubActionFailOn = "any" | "error" | "never";

export interface BuildGithubActionOutputsOptions {
  failOn?: GithubActionFailOn;
  /** Upper bound on annotations, including the truncation notice. */
  maxAnnotations?: number;
  /** Maximum PR comment length in UTF-16 code units. */
  maxCommentLength?: number;
}

export interface GithubActionOutputs {
  annotations: CheckRunAnnotation[];
  stepSummary: string;
  prComment: string;
  sarifJson: string;
  exitCode: number;
}

const UNCLASSIFIED = "unclassified";
const DEFAULT_MESSAGE = "CI failure";

// Matches the annotation and SARIF levels: failures caused by the change are
// errors, environmental or unknown ones are warnings.
const ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function fileOf(failure: GithubActionFailure): string {
  return trimmed(failure.file ?? failure.filePath);
}

function validLine(line: number | null | undefined): number | null {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : null;
}

function messageOf(failure: GithubActionFailure): string {
  return trimmed(failure.message) || DEFAULT_MESSAGE;
}

function compareFailures(a: GithubActionFailure, b: GithubActionFailure): number {
  return (
    compareStrings(fileOf(a), fileOf(b)) ||
    (validLine(a.line) ?? 0) - (validLine(b.line) ?? 0) ||
    compareStrings(trimmed(a.testName), trimmed(b.testName)) ||
    compareStrings(messageOf(a), messageOf(b)) ||
    compareStrings(a.category ?? "", b.category ?? "")
  );
}

function toStepSummaryFinding(failure: GithubActionFailure, ecosystem: FailureEcosystem): FailureFinding {
  const file = fileOf(failure);
  return {
    ecosystem,
    file: file === "" ? null : file,
    line: validLine(failure.line),
    testName: trimmed(failure.testName) || null,
    summary: messageOf(failure),
  };
}

// IDs follow the canonical order, so they are stable across input orderings.
function toCommentFinding(failure: GithubActionFailure, index: number): TriageFinding {
  const testName = trimmed(failure.testName);
  const finding: TriageFinding = {
    id: `F${index + 1}`,
    category: trimmed(failure.category) || UNCLASSIFIED,
    summary: testName === "" ? messageOf(failure) : `${testName}: ${messageOf(failure)}`,
    confidence: typeof failure.confidence === "number" ? failure.confidence : Number.NaN,
  };
  const file = fileOf(failure);
  if (file !== "") {
    finding.file = file;
    const line = validLine(failure.line);
    if (line !== null) finding.line = line;
  }
  return finding;
}

function isBlocking(failure: GithubActionFailure, failOn: GithubActionFailOn): boolean {
  if (failOn === "never") return false;
  return failOn === "any" || ERROR_CATEGORIES.has(failure.category ?? "");
}

export function buildGithubActionOutputs(
  pipelineResult: GithubActionPipelineResult,
  options: BuildGithubActionOutputsOptions = {},
): GithubActionOutputs {
  if (pipelineResult === null || typeof pipelineResult !== "object" || !Array.isArray(pipelineResult.failures)) {
    throw new TypeError("pipelineResult must be an object with a failures array");
  }
  const failOn = options.failOn ?? "any";
  const failures = [...pipelineResult.failures].sort(compareFailures);
  const ecosystem = pipelineResult.ecosystem ?? "unknown";

  const stepSummary = renderGhaStepSummary({
    schemaVersion: "0.1",
    ecosystem,
    findings: failures.map((failure) => toStepSummaryFinding(failure, ecosystem)),
    suggestedVerifyCommand: pipelineResult.suggestedVerifyCommand ?? null,
  });

  const prComment = formatPrComment(
    {
      repo: pipelineResult.repo,
      prNumber: pipelineResult.prNumber,
      commitSha: pipelineResult.commitSha,
      findings: failures.map(toCommentFinding),
    },
    { maxLength: options.maxCommentLength },
  );

  return {
    annotations: buildCheckRunAnnotations(failures, { maxAnnotations: options.maxAnnotations }),
    stepSummary,
    prComment,
    sarifJson: serializeSarifLog(buildSarifLog(failures, { toolVersion: pipelineResult.toolVersion })),
    exitCode: failures.some((failure) => isBlocking(failure, failOn)) ? EXIT_FAILURES : EXIT_OK,
  };
}
