// Conventional-commit linter for commit subjects and bodies.
//
// Zero runtime dependencies. Each message is parsed as
// `type(scope)!: description`, an optional body separated by a blank line, and
// optional `BREAKING CHANGE:` footers. Violations of the type, scope, subject,
// body, and breaking-change rules are reported as findings sorted by message
// index, line, and rule, so the same input always produces the same output.

export type CommitLintSeverity = "error" | "warning";

export type CommitLintRule =
  | "header-empty"
  | "header-format"
  | "header-max-length"
  | "type-case"
  | "type-enum"
  | "scope-empty"
  | "scope-format"
  | "scope-enum"
  | "scope-required"
  | "subject-empty"
  | "subject-full-stop"
  | "body-leading-blank"
  | "breaking-change-format"
  | "breaking-change-description";

export interface CommitLintFinding {
  /** Position of the message in the input array. */
  index: number;
  /** 1-based line within the message the finding refers to. */
  line: number;
  rule: CommitLintRule;
  severity: CommitLintSeverity;
  message: string;
}

export interface CommitLintOptions {
  /** Allowed commit types. */
  types?: readonly string[];
  /** Allowed scopes; any well-formed scope is accepted when omitted. */
  scopes?: readonly string[];
  /** Report commits without a scope. */
  requireScope?: boolean;
  /** Maximum header length in characters. */
  maxHeaderLength?: number;
  /** Skip git-generated merge and revert messages. */
  ignoreGenerated?: boolean;
}

export const DEFAULT_TYPES: readonly string[] = [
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
export const DEFAULT_MAX_HEADER_LENGTH = 100;

// The description is optional here so "feat:" reports subject-empty, not header-format.
const HEADER_PATTERN = /^([^\s():!]+)(?:\(([^()]*)\))?(!)?:(?: (.*))?$/;
const SCOPE_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;
const GENERATED_PATTERN = /^(?:Merge (?:branch|pull request|remote-tracking branch|tag) |Revert ")/;
// Upper-case variants are always footer attempts; other casings only when followed by a colon,
// so prose such as "Breaking changes are listed below" is not flagged.
const BREAKING_UPPER_PATTERN = /^BREAKING[ -]?CHANGES?\b/;
const BREAKING_ANY_CASE_PATTERN = /^breaking[ -]?changes?\s*(?::|$)/i;
const BREAKING_FOOTER_PATTERN = /^BREAKING[ -]CHANGE:(.*)$/;

type Reporter = (line: number, rule: CommitLintRule, severity: CommitLintSeverity, message: string) => void;

function compareFindings(a: CommitLintFinding, b: CommitLintFinding): number {
  if (a.index !== b.index) return a.index - b.index;
  if (a.line !== b.line) return a.line - b.line;
  return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
}

/** Splits a raw message into lines, dropping git comment lines and trailing blank lines. */
function messageLines(raw: string): string[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  // Keep line numbers stable by blanking comments instead of removing them.
  const cleaned = lines.map((line) => (line.startsWith("#") ? "" : line.trimEnd()));
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") cleaned.pop();
  return cleaned;
}

function lintHeader(header: string, report: Reporter, options: CommitLintOptions): void {
  const maxLength = options.maxHeaderLength ?? DEFAULT_MAX_HEADER_LENGTH;
  if (header.length > maxLength) {
    report(1, "header-max-length", "warning", `Header is ${header.length} characters; the limit is ${maxLength}.`);
  }

  const match = HEADER_PATTERN.exec(header);
  if (match === null) {
    report(1, "header-format", "error", 'Header must match "type(scope)!: description".');
    return;
  }
  const [, type, scope, , subject = ""] = match;

  const types = options.types ?? DEFAULT_TYPES;
  if (type !== type.toLowerCase()) {
    report(1, "type-case", "error", `Type "${type}" must be lowercase.`);
  }
  if (!types.includes(type.toLowerCase())) {
    report(1, "type-enum", "error", `Type "${type}" is not one of: ${types.join(", ")}.`);
  }

  if (scope === undefined) {
    if (options.requireScope) report(1, "scope-required", "error", "Header must include a scope.");
  } else if (scope.trim() === "") {
    report(1, "scope-empty", "error", "Scope parentheses must not be empty.");
  } else if (!SCOPE_PATTERN.test(scope)) {
    report(1, "scope-format", "error", `Scope "${scope}" must be lowercase without spaces.`);
  } else if (options.scopes !== undefined && !options.scopes.includes(scope)) {
    report(1, "scope-enum", "error", `Scope "${scope}" is not one of: ${options.scopes.join(", ")}.`);
  }

  if (subject.trim() === "") {
    report(1, "subject-empty", "error", "Description after the colon must not be empty.");
  } else if (subject.endsWith(".")) {
    report(1, "subject-full-stop", "warning", "Description must not end with a full stop.");
  }
}

function lintBody(lines: readonly string[], report: Reporter): void {
  if (lines.length > 1 && lines[1] !== "") {
    report(2, "body-leading-blank", "error", "Body must be separated from the header by a blank line.");
  }
  for (let i = 1; i < lines.length; i++) {
    const text = lines[i];
    if (!BREAKING_UPPER_PATTERN.test(text) && !BREAKING_ANY_CASE_PATTERN.test(text)) continue;
    const footer = BREAKING_FOOTER_PATTERN.exec(text);
    if (footer === null) {
      report(i + 1, "breaking-change-format", "error", 'Breaking-change footer must be written "BREAKING CHANGE: <description>".');
    } else if (footer[1].trim() === "") {
      report(i + 1, "breaking-change-description", "error", "Breaking-change footer must describe the change.");
    }
  }
}

/** Lints each commit message against the conventional-commit grammar. */
export function lintConventionalCommits(
  messages: readonly string[],
  options: CommitLintOptions = {},
): CommitLintFinding[] {
  const ignoreGenerated = options.ignoreGenerated ?? true;
  const findings: CommitLintFinding[] = [];
  messages.forEach((raw, index) => {
    const report: Reporter = (line, rule, severity, message) => {
      findings.push({ index, line, rule, severity, message });
    };
    const lines = messageLines(raw);
    const header = lines[0] ?? "";
    if (header.trim() === "") {
      report(1, "header-empty", "error", "Commit message must start with a non-empty header.");
      return;
    }
    if (ignoreGenerated && GENERATED_PATTERN.test(header)) return;
    lintHeader(header, report, options);
    lintBody(lines, report);
  });
  return findings.sort(compareFindings);
}
