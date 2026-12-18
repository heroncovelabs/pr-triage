// GitHub Actions `::error`/`::warning` workflow commands for triaged CI
// failures that carry file/line coordinates.
//
// Zero runtime dependencies: the same failures always produce the same lines,
// regardless of input order. Failures without a safe repository-relative path
// are skipped, since an annotation must point at a file in the repository.
// GitHub displays at most 10 error and 10 warning annotations per step, so each
// level is capped at `maxPerLevel`; when anything is dropped a trailing
// `::notice::` line says how many were omitted. Values are escaped the same way
// as @actions/core so a hostile log line cannot terminate a command early or
// inject a second one.

import { normalizeAnnotationPath } from "./annotations.js";
import type { FailureCategory } from "./classify.js";

export type WorkflowAnnotationLevel = "error" | "warning";

export interface WorkflowAnnotationFailure {
  category?: FailureCategory | string | null;
  // Overrides the level derived from `category`.
  level?: WorkflowAnnotationLevel;
  message: string;
  file?: string | null;
  // Accepted as an alias of `file` so `ParsedFailure` records can be passed directly.
  filePath?: string | null;
  line?: number | null;
  endLine?: number | null;
  testName?: string | null;
}

export interface EmitWorkflowAnnotationsOptions {
  /** Upper bound on emitted commands per level (errors and warnings are capped separately). */
  maxPerLevel?: number;
}

/** GitHub displays at most this many annotations of each level per step. */
export const DEFAULT_MAX_PER_LEVEL = 10;

const DEFAULT_MESSAGE = "CI failure";

// Matches the SARIF rule levels: failures caused by the change are errors,
// environmental or unknown ones are warnings.
const ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

const LEVELS: readonly WorkflowAnnotationLevel[] = ["error", "warning"];

interface WorkflowAnnotation {
  level: WorkflowAnnotationLevel;
  file: string;
  line: number | null;
  endLine: number | null;
  title: string;
  message: string;
}

export function escapeWorkflowData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function escapeWorkflowProperty(value: string): string {
  return escapeWorkflowData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isValidLine(line: number | null | undefined): line is number {
  return typeof line === "number" && Number.isInteger(line) && line >= 1;
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function levelFor(failure: WorkflowAnnotationFailure): WorkflowAnnotationLevel {
  if (failure.level !== undefined) return failure.level;
  return ERROR_CATEGORIES.has(failure.category ?? "") ? "error" : "warning";
}

function toAnnotation(failure: WorkflowAnnotationFailure): WorkflowAnnotation | null {
  const file = normalizeAnnotationPath(failure.file ?? failure.filePath);
  if (file === null) return null;
  const line = isValidLine(failure.line) ? failure.line : null;
  const endLine = line !== null && isValidLine(failure.endLine) && failure.endLine > line ? failure.endLine : null;
  return {
    level: levelFor(failure),
    file,
    line,
    endLine,
    title: trimmed(failure.testName),
    message: trimmed(failure.message) || DEFAULT_MESSAGE,
  };
}

// Annotations without a line sort after those with one in the same file.
function compareAnnotations(a: WorkflowAnnotation, b: WorkflowAnnotation): number {
  return (
    compareStrings(a.file, b.file) ||
    (a.line ?? Infinity) - (b.line ?? Infinity) ||
    (a.endLine ?? 0) - (b.endLine ?? 0) ||
    compareStrings(a.title, b.title) ||
    compareStrings(a.message, b.message)
  );
}

function formatCommand(annotation: WorkflowAnnotation): string {
  const properties = [`file=${escapeWorkflowProperty(annotation.file)}`];
  if (annotation.line !== null) properties.push(`line=${annotation.line}`);
  if (annotation.endLine !== null) properties.push(`endLine=${annotation.endLine}`);
  if (annotation.title !== "") properties.push(`title=${escapeWorkflowProperty(annotation.title)}`);
  return `::${annotation.level} ${properties.join(",")}::${escapeWorkflowData(annotation.message)}`;
}

function resolveMaxPerLevel(maxPerLevel: number | undefined): number {
  if (maxPerLevel === undefined) return DEFAULT_MAX_PER_LEVEL;
  if (!Number.isInteger(maxPerLevel) || maxPerLevel < 1) {
    throw new RangeError(`maxPerLevel must be an integer >= 1, got ${maxPerLevel}`);
  }
  return maxPerLevel;
}

/**
 * Emits one workflow command per failure with a safe file path: errors first,
 * then warnings, each sorted by file, line, title and message and capped at
 * `maxPerLevel`, followed by a notice when any were omitted.
 */
export function emitWorkflowAnnotations(
  failures: readonly WorkflowAnnotationFailure[],
  options: EmitWorkflowAnnotationsOptions = {},
): string[] {
  const maxPerLevel = resolveMaxPerLevel(options.maxPerLevel);
  const annotations = failures
    .map(toAnnotation)
    .filter((annotation): annotation is WorkflowAnnotation => annotation !== null)
    .sort(compareAnnotations);

  const lines: string[] = [];
  const omitted: string[] = [];
  for (const level of LEVELS) {
    const ofLevel = annotations.filter((annotation) => annotation.level === level);
    lines.push(...ofLevel.slice(0, maxPerLevel).map(formatCommand));
    if (ofLevel.length > maxPerLevel) omitted.push(`${ofLevel.length - maxPerLevel} ${level}`);
  }
  if (omitted.length > 0) {
    lines.push(`::notice::Annotations truncated: omitted ${omitted.join(", ")} annotation(s).`);
  }
  return lines;
}
