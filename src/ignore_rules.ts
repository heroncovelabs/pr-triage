// Parsing and application of line-based ignore rule files.
//
// Each non-blank line that does not start with `#` is a rule:
//
//   <file-glob> [ecosystem=<name>] [expires=YYYY-MM-DD]  # optional reason
//
// The glob uses the same syntax as `matchesGlob` in filter.ts. A `#` preceded
// by whitespace starts an inline comment, which becomes the rule's reason. A
// rule with `expires` stops applying at 00:00 UTC on that date. The first
// matching active rule ignores a failure; input order is preserved.
// This module has zero runtime dependencies.

import { matchesGlob } from "./filter.js";
import type { FailureEcosystem, FailureFinding } from "./types.js";

export interface IgnoreRule {
  pattern: string;
  ecosystem: FailureEcosystem | null;
  // Expiration date as YYYY-MM-DD, or null for a rule that never expires.
  expires: string | null;
  reason: string | null;
  // 1-based line number of the rule in the parsed text.
  line: number;
}

export interface IgnoredFailure {
  failure: FailureFinding;
  rule: IgnoreRule;
}

export interface ApplyIgnoreOptions {
  // Reference time for expiration checks; defaults to the current time.
  now?: Date;
}

const ECOSYSTEMS: readonly FailureEcosystem[] = ["pytest", "vitest", "jest", "tsc", "eslint", "unknown"];

function parseDate(value: string, lineNumber: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match !== null) {
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return value;
  }
  throw new Error(`line ${lineNumber}: invalid expires date "${value}" (expected YYYY-MM-DD)`);
}

function parseEcosystem(value: string, lineNumber: number): FailureEcosystem {
  const ecosystem = ECOSYSTEMS.find((name) => name === value);
  if (ecosystem === undefined) {
    throw new Error(`line ${lineNumber}: unknown ecosystem "${value}"`);
  }
  return ecosystem;
}

function parseRule(body: string, reason: string | null, lineNumber: number): IgnoreRule {
  const [pattern, ...options] = body.split(/\s+/);
  const rule: IgnoreRule = { pattern, ecosystem: null, expires: null, reason, line: lineNumber };
  for (const option of options) {
    const separator = option.indexOf("=");
    const key = separator === -1 ? option : option.slice(0, separator);
    const value = separator === -1 ? "" : option.slice(separator + 1);
    if (key === "ecosystem" && rule.ecosystem === null) {
      rule.ecosystem = parseEcosystem(value, lineNumber);
    } else if (key === "expires" && rule.expires === null) {
      rule.expires = parseDate(value, lineNumber);
    } else {
      throw new Error(`line ${lineNumber}: unexpected option "${option}"`);
    }
  }
  return rule;
}

export function parseIgnoreConfig(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) return;
    const comment = /\s#/.exec(line);
    const body = comment === null ? line : line.slice(0, comment.index).trimEnd();
    const reason = comment === null ? "" : line.slice(comment.index).trim().slice(1).trim();
    rules.push(parseRule(body, reason === "" ? null : reason, lineNumber));
  });
  return rules;
}

function isActive(rule: IgnoreRule, now: Date): boolean {
  return rule.expires === null || now.getTime() < Date.parse(`${rule.expires}T00:00:00Z`);
}

function ruleMatches(rule: IgnoreRule, failure: FailureFinding): boolean {
  if (rule.ecosystem !== null && rule.ecosystem !== failure.ecosystem) return false;
  return failure.file !== null && matchesGlob(failure.file, rule.pattern);
}

export function applyIgnoreRules(
  failures: readonly FailureFinding[],
  rules: readonly IgnoreRule[],
  options: ApplyIgnoreOptions = {},
): { kept: FailureFinding[]; ignored: IgnoredFailure[] } {
  const now = options.now ?? new Date();
  const activeRules = rules.filter((rule) => isActive(rule, now));
  const result: { kept: FailureFinding[]; ignored: IgnoredFailure[] } = { kept: [], ignored: [] };
  for (const failure of failures) {
    const rule = activeRules.find((candidate) => ruleMatches(candidate, failure));
    if (rule === undefined) {
      result.kept.push(failure);
    } else {
      result.ignored.push({ failure, rule });
    }
  }
  return result;
}
