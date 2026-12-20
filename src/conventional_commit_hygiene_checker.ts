// Conventional-commit hygiene checker for an injected list of commit subjects.
//
// Zero runtime dependencies. Each subject is checked against a fixed set of
// hygiene rules and parsed as `type(scope)!: description`:
//
// - commit-subject-empty            subject is empty, or only whitespace
// - commit-subject-whitespace       subject starts or ends with whitespace
// - commit-subject-multiline        subject has more than one line
// - commit-subject-length           subject is longer than the limit
// - commit-type-missing             no type token before the colon
// - commit-type-format              type is not a single word of lowercase letters
// - commit-type-enum                type is not one of the allowed types
// - commit-scope-empty              scope parentheses are empty
// - commit-scope-format             scope is not lowercase alphanumerics joined by . _ / -
// - commit-scope-enum               scope is not one of the configured scopes
// - commit-separator-missing        no `:` separator after the type or scope
// - commit-separator-whitespace     whitespace before `:`, or no single space after it
// - commit-description-missing      description after the colon is empty
// - commit-description-punctuation  description ends with a full stop or ellipsis
// - commit-description-length       description is longer than the limit
// - commit-description-case         description starts with an uppercase letter
//
// Every violation carries a stable rule id and the offending text: the exact
// fragment the rule objected to (the type, scope, description, separator,
// punctuation, or whitespace run), or the whole subject for subject-level
// rules and size limits. Results are ordered by subject index, then rule id,
// then offending text, so the same input always produces the same output. The
// input array is never mutated and entries that are not strings are reported
// as violations instead of throwing.

/** The eleven commit types accepted by default. */
export const DEFAULT_COMMIT_TYPES: readonly string[] = [
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
];

/** Default maximum subject length in characters. */
export const DEFAULT_MAX_SUBJECT_LENGTH = 100;

/** Default maximum description length in characters. */
export const DEFAULT_MAX_DESCRIPTION_LENGTH = 72;

/** Stable identifiers of every hygiene rule. */
export const COMMIT_HYGIENE_RULE_IDS = [
  "commit-subject-empty",
  "commit-subject-whitespace",
  "commit-subject-multiline",
  "commit-subject-length",
  "commit-type-missing",
  "commit-type-format",
  "commit-type-enum",
  "commit-scope-empty",
  "commit-scope-format",
  "commit-scope-enum",
  "commit-separator-missing",
  "commit-separator-whitespace",
  "commit-description-missing",
  "commit-description-punctuation",
  "commit-description-length",
  "commit-description-case",
] as const;

export type CommitViolationRule = (typeof COMMIT_HYGIENE_RULE_IDS)[number];

export interface CommitViolation {
  /** Position of the offending subject in the injected list. */
  subjectIndex: number;
  /** Identifier of the hygiene rule that was broken. */
  rule: CommitViolationRule;
  /** Offending text: the fragment the rule objected to, or the whole subject. */
  offendingText: string;
  /** Human-readable explanation of the rule break. */
  message: string;
}

export interface CommitHygieneOptions {
  /** Allowed types; defaults to DEFAULT_COMMIT_TYPES. */
  types?: readonly string[];
  /** Allowed scopes; any well-formed scope is accepted when omitted. */
  scopes?: readonly string[];
  /** Maximum description length in characters (default 72). */
  maxDescriptionLength?: number;
  /** Maximum subject length in characters (default 100). */
  maxSubjectLength?: number;
}

// A type token is one word of ASCII letters: separators are rejected as format
// errors, mixed case is a format error, and an unknown lowercase word falls
// through to commit-type-enum.
const TYPE_PATTERN = /^[a-z]+$/;
const SCOPE_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;
const TYPE_TOKEN = /^[^\s():!]+/;
const LINE_BREAK = /[\r\n]/;

type Reporter = (rule: CommitViolationRule, offendingText: string, message: string) => void;

interface ResolvedOptions {
  types: readonly string[];
  scopes: readonly string[] | undefined;
  maxSubjectLength: number;
  maxDescriptionLength: number;
}

function resolveOptions(options: CommitHygieneOptions): ResolvedOptions {
  return {
    types: options.types ?? DEFAULT_COMMIT_TYPES,
    scopes: options.scopes,
    maxSubjectLength: options.maxSubjectLength ?? DEFAULT_MAX_SUBJECT_LENGTH,
    maxDescriptionLength: options.maxDescriptionLength ?? DEFAULT_MAX_DESCRIPTION_LENGTH,
  };
}

/** Reports edge whitespace on the header and returns the trimmed header. */
function reportWhitespace(header: string, report: Reporter): string {
  let trimmed = header;
  const leadingLength = trimmed.length - trimmed.trimStart().length;
  if (leadingLength > 0) {
    report("commit-subject-whitespace", trimmed.slice(0, leadingLength), "Subject must not start with whitespace.");
    trimmed = trimmed.slice(leadingLength);
  }
  const trailingLength = trimmed.length - trimmed.trimEnd().length;
  if (trailingLength > 0) {
    report(
      "commit-subject-whitespace",
      trimmed.slice(trimmed.length - trailingLength),
      "Subject must not end with whitespace.",
    );
    trimmed = trimmed.slice(0, trimmed.length - trailingLength);
  }
  return trimmed;
}

function reportType(type: string, report: Reporter, resolved: ResolvedOptions): void {
  if (!TYPE_PATTERN.test(type)) {
    report(
      "commit-type-format",
      type,
      'Type must be a single lowercase word such as "feat" or "fix".',
    );
  } else if (!resolved.types.includes(type)) {
    report("commit-type-enum", type, `Type "${type}" is not one of: ${resolved.types.join(", ")}.`);
  }
}

function reportScope(scope: string, report: Reporter, resolved: ResolvedOptions): void {
  if (scope.trim() === "") {
    report("commit-scope-empty", scope, "Scope parentheses must not be empty.");
    return;
  }
  if (!SCOPE_PATTERN.test(scope)) {
    report("commit-scope-format", scope, "Scope must be lowercase without spaces, e.g. api, web, api/v2.");
    return;
  }
  if (resolved.scopes !== undefined && !resolved.scopes.includes(scope)) {
    report("commit-scope-enum", scope, `Scope "${scope}" is not one of: ${resolved.scopes.join(", ")}.`);
  }
}

function reportDescription(description: string, report: Reporter, resolved: ResolvedOptions): void {
  const trimmed = description.trimEnd();
  if (trimmed.trim() === "") {
    report("commit-description-missing", description, "Description after the colon must not be empty.");
    return;
  }
  if (!/^ \S/.test(trimmed)) {
    report(
      "commit-separator-whitespace",
      trimmed,
      "Separate the colon from the description with exactly one space.",
    );
    return;
  }
  const text = trimmed.slice(1);
  if (text[0] !== text[0].toLowerCase()) {
    report("commit-description-case", text[0], "Description should start with a lowercase letter.");
  }
  const punctuation = /(?:\.{3}|\.)$/.exec(text)?.[0];
  if (punctuation !== undefined) {
    report(
      "commit-description-punctuation",
      punctuation,
      punctuation === "..." ? "Description must not end with an ellipsis." : "Description must not end with a full stop.",
    );
  }
  if (text.length > resolved.maxDescriptionLength) {
    report(
      "commit-description-length",
      text,
      `Description is ${text.length} characters; the limit is ${resolved.maxDescriptionLength}.`,
    );
  }
}

/** Reports header rules for a header that has no colon before the description. */
function reportMissingSeparator(header: string, report: Reporter, resolved: ResolvedOptions): void {
  const token = TYPE_TOKEN.exec(header)?.[0] ?? "";
  if (token === "") {
    report("commit-type-missing", header, 'Subject must start with a type, e.g. "feat: add thing".');
    return;
  }
  reportType(token, report, resolved);
  let index = token.length;
  if (header[index] === "(") {
    const close = header.indexOf(")", index + 1);
    const scope = close === -1 ? header.slice(index + 1) : header.slice(index + 1, close);
    reportScope(scope, report, resolved);
    index = close === -1 ? header.length : close + 1;
  }
  const rest = header.slice(index).replace(/^!/, "");
  if (rest.trim() === "") {
    report("commit-separator-missing", header, 'Separate the type from the description with ": ".');
    return;
  }
  report("commit-separator-missing", rest, 'Separate the type from the description with ": ".');
  reportDescription(rest, report, resolved);
}

/** Reports header rules for one header line. */
function reportHeader(headerLine: string, report: Reporter, resolved: ResolvedOptions): void {
  let header = headerLine;
  if (header.length > resolved.maxSubjectLength) {
    report(
      "commit-subject-length",
      header,
      `Subject is ${header.length} characters; the limit is ${resolved.maxSubjectLength}.`,
    );
  }
  const lineBreak = header.search(LINE_BREAK);
  if (lineBreak !== -1) header = header.slice(0, lineBreak);
  const colon = header.indexOf(":");
  if (colon === -1) {
    reportMissingSeparator(header, report, resolved);
    return;
  }

  const before = header.slice(0, colon);
  const after = header.slice(colon + 1);
  if (before.trim() === "") {
    report(
      "commit-type-missing",
      before.trimStart() + ":",
      'Subject must start with a type before the colon, e.g. "feat: add thing".',
    );
    reportDescription(after, report, resolved);
    return;
  }
  const trimmedBefore = before.trimEnd();
  if (trimmedBefore.length < before.length) {
    report(
      "commit-separator-whitespace",
      before.slice(trimmedBefore.length) + ":",
      "Remove the whitespace before the colon.",
    );
  }

  const open = trimmedBefore.indexOf("(");
  if (open === -1) {
    const bareType = trimmedBefore.replace(/!$/, "");
    if (bareType === "") {
      report("commit-type-missing", trimmedBefore, 'Subject must start with a type before the colon, e.g. "feat: add thing".');
    } else {
      reportType(bareType, report, resolved);
    }
    reportDescription(after, report, resolved);
    return;
  }

  const type = trimmedBefore.slice(0, open);
  if (type.trim() === "") {
    report("commit-type-missing", type + "(", 'Subject must start with a type before the scope: "type(scope):".');
    return;
  }
  reportType(type.trimEnd(), report, resolved);
  if (/\s$/.test(type)) {
    report("commit-type-format", type, 'Put no whitespace between the type and the scope: "type(scope):".');
    return;
  }
  const close = trimmedBefore.indexOf(")", open + 1);
  if (close === -1) {
    report("commit-scope-format", trimmedBefore.slice(open), "Scope must be closed with a matching parenthesis.");
    return;
  }
  reportScope(trimmedBefore.slice(open + 1, close), report, resolved);
  const trailing = trimmedBefore.slice(close + 1);
  if (trailing !== "" && trailing !== "!") {
    report("commit-scope-format", trailing, 'Only an optional "!" may follow the closing scope parenthesis.');
    return;
  }
  reportDescription(after, report, resolved);
}

function reportSubject(subject: string, report: Reporter, resolved: ResolvedOptions): void {
  if (subject.trim() === "") {
    report("commit-subject-empty", subject, "Commit subject must not be empty.");
    return;
  }
  const lineBreak = subject.search(LINE_BREAK);
  if (lineBreak !== -1) {
    report(
      "commit-subject-multiline",
      subject,
      "Commit subject must be a single line; move details into the commit body.",
    );
  }
  const firstLine = lineBreak === -1 ? subject : subject.slice(0, lineBreak);
  const header = reportWhitespace(firstLine, report);
  reportHeader(header, report, resolved);
}

function compareViolations(a: CommitViolation, b: CommitViolation): number {
  if (a.subjectIndex !== b.subjectIndex) return a.subjectIndex - b.subjectIndex;
  if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
  if (a.offendingText !== b.offendingText) return a.offendingText < b.offendingText ? -1 : 1;
  return 0;
}

/**
 * Checks an injected list of commit subjects against conventional-commit
 * hygiene rules and returns deterministic violations.
 *
 * Violations are ordered by subject index, then rule id, then offending text.
 * The input array is never mutated. Only the first line of a multi-line entry
 * is parsed, so extra lines are reported once as a multiline violation.
 * Entries that are not strings are reported as `commit-type-missing` with
 * the offending text `String(subject)`.
 */
export function checkConventionalCommitHygiene(
  subjects: readonly string[],
  options: CommitHygieneOptions = {},
): CommitViolation[] {
  const resolved = resolveOptions(options);
  const violations: CommitViolation[] = [];
  const entries: readonly unknown[] = Array.isArray(subjects) ? subjects : [];
  for (let subjectIndex = 0; subjectIndex < entries.length; subjectIndex++) {
    const subject = entries[subjectIndex];
    const report: Reporter = (rule, offendingText, message) => {
      violations.push({ subjectIndex, rule, offendingText, message });
    };
    if (typeof subject !== "string") {
      report("commit-type-missing", String(subject), "Commit subject must be a string.");
      continue;
    }
    reportSubject(subject, report, resolved);
  }
  return violations.sort(compareViolations);
}
