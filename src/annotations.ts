// GitHub Checks API annotations for classified CI failures.
//
// Zero runtime dependencies: the same failures always produce the same
// annotations, regardless of input order. The Checks API requires every
// annotation to point at a file in the repository, so failures without a safe
// repository-relative path (absolute, URI scheme, drive letter, control
// characters, or `..` traversal) are skipped. At most `maxAnnotations`
// annotations are returned; when failures are dropped the last slot carries a
// notice saying how many were omitted.

import type { FailureCategory } from "./classify.js";

export type CheckRunAnnotationLevel = "failure" | "warning" | "notice";

export interface CheckRunAnnotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: CheckRunAnnotationLevel;
  title: string;
  message: string;
}

export interface AnnotationFailureRecord {
  category?: FailureCategory | string | null;
  // Overrides the level derived from `category`.
  level?: CheckRunAnnotationLevel;
  message: string;
  file?: string | null;
  // Accepted as an alias of `file` so `ParsedFailure` records can be passed directly.
  filePath?: string | null;
  line?: number | null;
  endLine?: number | null;
  testName?: string | null;
}

export interface BuildCheckRunAnnotationsOptions {
  /** Upper bound on returned annotations, including the truncation notice. */
  maxAnnotations?: number;
}

/** The Checks API accepts at most this many annotations per request. */
export const DEFAULT_MAX_ANNOTATIONS = 50;
/** The Checks API rejects annotation titles longer than this many characters. */
export const MAX_TITLE_LENGTH = 255;
/** The Checks API rejects annotation messages longer than this many characters. */
export const MAX_MESSAGE_LENGTH = 65535;

const DEFAULT_TITLE = "CI failure";
const DEFAULT_MESSAGE = "CI failure";
const TRUNCATION_TITLE = "Annotations truncated";
const ELLIPSIS = "…";

// Matches the SARIF rule levels: failures caused by the change are failures,
// environmental or unknown ones are warnings.
const FAILURE_CATEGORIES: ReadonlySet<string> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

const LEVEL_ORDER: Readonly<Record<CheckRunAnnotationLevel, number>> = {
  failure: 0,
  warning: 1,
  notice: 2,
};

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Cuts `text` to at most `length` code units (ellipsis included) without
// splitting a surrogate pair.
function truncate(text: string, length: number): string {
  if (text.length <= length) return text;
  const sliced = text.slice(0, length - ELLIPSIS.length);
  const last = sliced.charCodeAt(sliced.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced) + ELLIPSIS;
}

/**
 * Normalizes a repository-relative path for an annotation, or returns null
 * when the path is empty, absolute, has a URI scheme or drive letter, contains
 * control characters, or traverses outside the root via `..`.
 */
export function normalizeAnnotationPath(path: string | null | undefined): string | null {
  if (typeof path !== "string") return null;
  const trimmed = path.trim().replace(/\\/g, "/");
  if (trimmed === "" || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return null;

  const segments: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

function isValidLine(line: number | null | undefined): line is number {
  return typeof line === "number" && Number.isInteger(line) && line >= 1;
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function levelFor(failure: AnnotationFailureRecord): CheckRunAnnotationLevel {
  if (failure.level !== undefined) return failure.level;
  return FAILURE_CATEGORIES.has(failure.category ?? "") ? "failure" : "warning";
}

function toAnnotation(failure: AnnotationFailureRecord): CheckRunAnnotation | null {
  const path = normalizeAnnotationPath(failure.file ?? failure.filePath);
  if (path === null) return null;
  const startLine = isValidLine(failure.line) ? failure.line : 1;
  const endLine = isValidLine(failure.endLine) && failure.endLine >= startLine ? failure.endLine : startLine;
  return {
    path,
    start_line: startLine,
    end_line: endLine,
    annotation_level: levelFor(failure),
    title: truncate(trimmed(failure.testName) || DEFAULT_TITLE, MAX_TITLE_LENGTH),
    message: truncate(trimmed(failure.message) || DEFAULT_MESSAGE, MAX_MESSAGE_LENGTH),
  };
}

function compareAnnotations(a: CheckRunAnnotation, b: CheckRunAnnotation): number {
  return (
    LEVEL_ORDER[a.annotation_level] - LEVEL_ORDER[b.annotation_level] ||
    compareStrings(a.path, b.path) ||
    a.start_line - b.start_line ||
    a.end_line - b.end_line ||
    compareStrings(a.title, b.title) ||
    compareStrings(a.message, b.message)
  );
}

function resolveMaxAnnotations(maxAnnotations: number | undefined): number {
  if (maxAnnotations === undefined) return DEFAULT_MAX_ANNOTATIONS;
  if (!Number.isInteger(maxAnnotations) || maxAnnotations < 1) {
    throw new RangeError(`maxAnnotations must be an integer >= 1, got ${maxAnnotations}`);
  }
  return maxAnnotations;
}

// The notice takes the slot of the first omitted annotation, so at least two
// annotations are always omitted when it is emitted.
function truncationNotice(firstOmitted: CheckRunAnnotation, shown: number, total: number): CheckRunAnnotation {
  return {
    path: firstOmitted.path,
    start_line: firstOmitted.start_line,
    end_line: firstOmitted.start_line,
    annotation_level: "notice",
    title: TRUNCATION_TITLE,
    message: `${total - shown} more annotations were omitted; showing ${shown} of ${total}.`,
  };
}

export function buildCheckRunAnnotations(
  failures: readonly AnnotationFailureRecord[],
  options: BuildCheckRunAnnotationsOptions = {},
): CheckRunAnnotation[] {
  const maxAnnotations = resolveMaxAnnotations(options.maxAnnotations);
  const annotations = failures
    .map(toAnnotation)
    .filter((annotation): annotation is CheckRunAnnotation => annotation !== null)
    .sort(compareAnnotations);
  if (annotations.length <= maxAnnotations) return annotations;

  const shown = maxAnnotations - 1;
  return [...annotations.slice(0, shown), truncationNotice(annotations[shown], shown, annotations.length)];
}
