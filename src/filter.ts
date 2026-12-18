// Deterministic filtering of failure findings.
//
// Findings are checked against the criteria in a fixed order — ecosystem,
// severity, include globs, exclude globs, ignore rules — and the first check
// that rejects a finding supplies its explanation. Input order is preserved.
// This module has zero runtime dependencies.

import type { FailureEcosystem, FailureFinding } from "./types.js";

export type FailureSeverity = "info" | "warning" | "error";

// Findings may optionally carry a severity; those that do not are treated as
// errors, since parsed test and compiler failures are errors by default.
export type FilterableFinding = FailureFinding & { severity?: FailureSeverity };

export interface IgnoreRule {
  // Identifier used in explanations; defaults to the rule's 1-based position.
  id?: string;
  // Glob matched against the finding's file (same syntax as include/exclude).
  file?: string;
  ecosystem?: FailureEcosystem;
  testName?: string;
  // Case-sensitive substring of the finding's summary.
  summaryIncludes?: string;
  reason: string;
}

export interface FilterCriteria {
  // When non-empty, only files matching at least one glob are kept.
  include?: readonly string[];
  // Files matching any of these globs are dropped.
  exclude?: readonly string[];
  // Findings below this severity are dropped.
  minSeverity?: FailureSeverity;
  // When non-empty, only findings from these ecosystems are kept.
  ecosystems?: readonly FailureEcosystem[];
  // A rule matches when every condition it specifies matches; a rule that
  // specifies no conditions matches nothing.
  ignore?: readonly IgnoreRule[];
}

export interface ExcludedFinding<T extends FilterableFinding = FilterableFinding> {
  finding: T;
  // 0-based position of the finding in the input.
  index: number;
  reason: string;
}

export interface FilterResult<T extends FilterableFinding = FilterableFinding> {
  kept: T[];
  excluded: ExcludedFinding<T>[];
}

const SEVERITY_RANK: Record<FailureSeverity, number> = { info: 0, warning: 1, error: 2 };
const DEFAULT_SEVERITY: FailureSeverity = "error";

const compiledGlobs = new Map<string, RegExp>();

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function escapeRegExp(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

// Supports `*` (within a segment), `?` (one character within a segment) and
// `**` (any number of segments). A glob without a slash matches the file name
// at any depth; a glob containing a slash is matched against the whole path.
function compileGlob(glob: string): RegExp {
  const body = normalizePath(glob);
  let source = "";
  let i = 0;
  while (i < body.length) {
    const atSegmentStart = i === 0 || body[i - 1] === "/";
    if (atSegmentStart && body.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 3;
    } else if (atSegmentStart && body.startsWith("**", i) && i + 2 === body.length) {
      source += ".*";
      i += 2;
    } else if (body[i] === "*") {
      source += "[^/]*";
      i += 1;
    } else if (body[i] === "?") {
      source += "[^/]";
      i += 1;
    } else {
      source += escapeRegExp(body[i]);
      i += 1;
    }
  }
  const prefix = body.includes("/") ? "^" : "^(?:.*/)?";
  return new RegExp(`${prefix}${source}$`);
}

function globRegExp(glob: string): RegExp {
  let regExp = compiledGlobs.get(glob);
  if (regExp === undefined) {
    regExp = compileGlob(glob);
    compiledGlobs.set(glob, regExp);
  }
  return regExp;
}

export function matchesGlob(filePath: string, glob: string): boolean {
  const path = normalizePath(filePath);
  return path !== "" && globRegExp(glob).test(path);
}

function ignoreRuleMatches(rule: IgnoreRule, finding: FilterableFinding): boolean {
  const conditions: boolean[] = [];
  if (rule.file !== undefined) {
    conditions.push(finding.file !== null && matchesGlob(finding.file, rule.file));
  }
  if (rule.ecosystem !== undefined) conditions.push(finding.ecosystem === rule.ecosystem);
  if (rule.testName !== undefined) conditions.push(finding.testName === rule.testName);
  if (rule.summaryIncludes !== undefined) {
    conditions.push(finding.summary.includes(rule.summaryIncludes));
  }
  return conditions.length > 0 && conditions.every(Boolean);
}

function rejectionReason(finding: FilterableFinding, criteria: FilterCriteria): string | null {
  const { include = [], exclude = [], ecosystems = [], ignore = [] } = criteria;

  if (ecosystems.length > 0 && !ecosystems.includes(finding.ecosystem)) {
    return `ecosystem "${finding.ecosystem}" is not one of: ${ecosystems.join(", ")}`;
  }

  const severity = finding.severity ?? DEFAULT_SEVERITY;
  if (
    criteria.minSeverity !== undefined &&
    SEVERITY_RANK[severity] < SEVERITY_RANK[criteria.minSeverity]
  ) {
    return `severity "${severity}" is below minimum "${criteria.minSeverity}"`;
  }

  if (include.length > 0) {
    if (finding.file === null) return "finding has no file to match include patterns";
    const file = finding.file;
    if (!include.some((glob) => matchesGlob(file, glob))) {
      return `file "${file}" matches no include pattern`;
    }
  }

  if (finding.file !== null) {
    const file = finding.file;
    const excludedBy = exclude.find((glob) => matchesGlob(file, glob));
    if (excludedBy !== undefined) {
      return `file "${file}" matches exclude pattern "${excludedBy}"`;
    }
  }

  const ruleIndex = ignore.findIndex((rule) => ignoreRuleMatches(rule, finding));
  if (ruleIndex !== -1) {
    const rule = ignore[ruleIndex];
    return `ignored by rule "${rule.id ?? String(ruleIndex + 1)}": ${rule.reason}`;
  }

  return null;
}

export function explainFilter<T extends FilterableFinding>(
  failures: readonly T[],
  criteria: FilterCriteria = {},
): FilterResult<T> {
  const result: FilterResult<T> = { kept: [], excluded: [] };
  failures.forEach((finding, index) => {
    const reason = rejectionReason(finding, criteria);
    if (reason === null) {
      result.kept.push(finding);
    } else {
      result.excluded.push({ finding, index, reason });
    }
  });
  return result;
}

export function filterFailures<T extends FilterableFinding>(
  failures: readonly T[],
  criteria: FilterCriteria = {},
): T[] {
  return explainFilter(failures, criteria).kept;
}
