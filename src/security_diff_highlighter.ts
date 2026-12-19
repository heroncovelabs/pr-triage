// Flags security-sensitive patterns on lines a unified diff adds, so reviewers
// see risky changes (dynamic code evaluation, shell execution, raw HTML, SQL
// built from strings, disabled TLS verification, wildcard CORS) with a file and
// line pointer plus remediation advice.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies. Only added lines are scanned; context and removed lines never
// produce signals, and comment-only lines are skipped. Matching is line-based,
// so constructs spanning several lines are not detected. Signals are sorted by
// file, line, column and rule, so the same input always produces the same
// output.

export type SecurityRule =
  | "dynamic-code-eval"
  | "shell-exec"
  | "dangerously-set-inner-html"
  | "sql-interpolation"
  | "tls-verification-disabled"
  | "wildcard-cors";

export type SecuritySeverity = "high" | "medium";

export interface SecuritySignal {
  rule: SecurityRule;
  severity: SecuritySeverity;
  /** Post-change path of the file the line was added to. */
  file: string;
  /** 1-based line number in the post-change file. */
  line: number;
  /** 1-based column of the first match on the line. */
  column: number;
  /** The added line with surrounding whitespace trimmed. */
  snippet: string;
  message: string;
  remediation: string;
}

interface RuleSpec {
  rule: SecurityRule;
  severity: SecuritySeverity;
  message: string;
  remediation: string;
  /** Returns the 0-based column of the first match, or -1 when absent. */
  find: (code: string) => number;
}

/** Returns the earliest 0-based position at which any pattern matches `code`, or -1. */
function firstMatch(code: string, patterns: readonly RegExp[]): number {
  let best = -1;
  for (const pattern of patterns) {
    const match = pattern.exec(code);
    if (match !== null && (best === -1 || match.index < best)) best = match.index;
  }
  return best;
}

const SQL_STATEMENT = /\b(?:SELECT\b.*\bFROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b/i;
const TEMPLATE_LITERAL = /`([^`]*)`/g;
const CONCATENATED_STRING = /(["'])((?:\\.|(?!\1)[^\\])*)\1\s*\+/g;

/** Finds SQL statements built with template interpolation or `+` concatenation. */
function findSqlInterpolation(code: string): number {
  for (const match of code.matchAll(TEMPLATE_LITERAL)) {
    if (match[1].includes("${") && SQL_STATEMENT.test(match[1])) return match.index!;
  }
  for (const match of code.matchAll(CONCATENATED_STRING)) {
    if (SQL_STATEMENT.test(match[2])) return match.index!;
  }
  return -1;
}

const RULES: readonly RuleSpec[] = [
  {
    rule: "dynamic-code-eval",
    severity: "high",
    message: "Dynamic code evaluation via eval() or the Function constructor.",
    remediation:
      "Avoid evaluating strings as code; use JSON.parse for data or an explicit dispatch table for behaviour.",
    find: (code) => firstMatch(code, [/(?<![\w$.])(?:eval|(?:new\s+)?Function)\s*\(/]),
  },
  {
    rule: "shell-exec",
    severity: "high",
    message: "Command executed through a shell via child_process.",
    remediation:
      "Use execFile or spawn with an argument array and shell: false, and never build commands from untrusted input.",
    find: (code) =>
      firstMatch(code, [
        /(?<![\w$.])(?:exec|execSync)\s*\(/,
        /\b(?:child_process|childProcess|cp)\s*\.\s*(?:exec|execSync)\s*\(/,
        /\bshell\s*:\s*true\b/,
      ]),
  },
  {
    rule: "dangerously-set-inner-html",
    severity: "medium",
    message: "Raw HTML injected with dangerouslySetInnerHTML.",
    remediation: "Render content as React children, or sanitize the HTML with a vetted sanitizer before injecting it.",
    find: (code) => firstMatch(code, [/\bdangerouslySetInnerHTML\b/]),
  },
  {
    rule: "sql-interpolation",
    severity: "high",
    message: "SQL statement built by string interpolation or concatenation.",
    remediation: "Use parameterized queries or prepared statements and pass values as bound parameters.",
    find: findSqlInterpolation,
  },
  {
    rule: "tls-verification-disabled",
    severity: "high",
    message: "TLS certificate verification is disabled.",
    remediation:
      "Keep certificate verification enabled; trust a private CA by configuring it (for example via the ca option) instead.",
    find: (code) =>
      firstMatch(code, [
        /\brejectUnauthorized\s*:\s*false\b/,
        /\bNODE_TLS_REJECT_UNAUTHORIZED\b["'\]]*\s*=\s*["']?0\b/,
        /\bstrictSSL\s*:\s*false\b/,
        /\bverify\s*=\s*False\b/,
      ]),
  },
  {
    rule: "wildcard-cors",
    severity: "medium",
    message: "CORS allows any origin.",
    remediation: "Restrict allowed origins to an explicit allowlist, especially for credentialed requests.",
    find: (code) =>
      firstMatch(code, [
        /Access-Control-Allow-Origin["']?\s*[,:=]\s*["']\*["']/i,
        /\borigin\s*:\s*["']\*["']/,
        /\bcors\(\s*\)/,
      ]),
  },
];

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const COMMENT_ONLY = /^(?:\/\/|\/\*|\*|#|--)/;

/** Normalises a `+++` path: drops a timestamp, unquotes and removes `b/`. */
function cleanPath(raw: string): string | null {
  let path = raw.split("\t")[0];
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    path = path.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (path === "/dev/null") return null;
  return path.startsWith("b/") ? path.slice(2) : path;
}

function scanLine(file: string, line: number, text: string, signals: SecuritySignal[]): void {
  const snippet = text.trim();
  if (snippet === "" || COMMENT_ONLY.test(snippet)) return;
  for (const spec of RULES) {
    const index = spec.find(text);
    if (index === -1) continue;
    signals.push({
      rule: spec.rule,
      severity: spec.severity,
      file,
      line,
      column: index + 1,
      snippet,
      message: spec.message,
      remediation: spec.remediation,
    });
  }
}

/**
 * Scans the lines added by a unified diff (`git diff` or `diff -u`) for
 * security-sensitive patterns. Malformed input never throws: lines outside a
 * recognised hunk are ignored.
 */
export function scanDiffSecuritySignals(diffText: string): SecuritySignal[] {
  const signals: SecuritySignal[] = [];
  let file: string | null = null;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  for (const line of diffText.split(/\r?\n/)) {
    if (oldRemaining > 0 || newRemaining > 0) {
      const marker = line[0] ?? " ";
      if (marker === "+" && newRemaining > 0) {
        if (file !== null) scanLine(file, newLine, line.slice(1), signals);
        newLine += 1;
        newRemaining -= 1;
        continue;
      }
      if (marker === "-" && oldRemaining > 0) {
        oldRemaining -= 1;
        continue;
      }
      if (marker === " " && oldRemaining > 0 && newRemaining > 0) {
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        continue;
      }
      if (marker === "\\") continue;
      // Anything else ends a malformed hunk and is treated as a header line.
      oldRemaining = 0;
      newRemaining = 0;
    }

    const hunk = HUNK_HEADER.exec(line);
    if (hunk !== null) {
      oldRemaining = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLine = Number(hunk[2]);
      newRemaining = hunk[3] === undefined ? 1 : Number(hunk[3]);
    } else if (line.startsWith("diff --git ")) {
      file = null;
    } else if (line.startsWith("+++ ")) {
      file = cleanPath(line.slice(4));
    }
  }

  return signals.sort(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      a.line - b.line ||
      a.column - b.column ||
      (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
  );
}
