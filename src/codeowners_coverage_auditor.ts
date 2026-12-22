// Audits a list of changed paths against an injected CODEOWNERS ownership table.
//
// Matching follows GitHub semantics via `owners.ts` (gitignore-style globs,
// last-match-wins). Three kinds of finding are reported per changed path:
// - "uncovered": no rule matches, or the last matching rule declares no owners.
// - "ambiguous": two or more owning rules match with different owner sets, so
//   the effective owners depend on rule order.
// - "multi-owner": the effective (last matching) rule declares two or more
//   owners, so review responsibility is shared.
// A path may yield both an "ambiguous" and a "multi-owner" finding. Output is
// deterministic: paths are normalized and de-duplicated, owner lists are sorted
// and de-duplicated, and findings are sorted by path, then kind. Zero runtime
// dependencies.

import { matchCodeowners } from "./owners.js";

export interface CodeownersCoverageRule {
  pattern: string;
  owners: readonly string[];
}

export type CodeownersFindingKind = "uncovered" | "ambiguous" | "multi-owner";

export interface CodeownersFinding {
  kind: CodeownersFindingKind;
  // Normalized changed path.
  path: string;
  // Sorted owners relevant to the finding: empty for "uncovered", the union of
  // all matching owners for "ambiguous", the effective owners for "multi-owner".
  owners: string[];
  // Ascending 0-based indexes into `rules` of the rules involved in the finding.
  ruleIndexes: number[];
}

interface NormalizedRule {
  pattern: string;
  owners: string[];
  index: number;
}

const KIND_ORDER: Record<CodeownersFindingKind, number> = {
  uncovered: 0,
  ambiguous: 1,
  "multi-owner": 2,
};

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function normalizeRules(rules: readonly CodeownersCoverageRule[]): NormalizedRule[] {
  if (!Array.isArray(rules)) {
    throw new TypeError("rules must be an array of rules");
  }

  return rules.map((rule: CodeownersCoverageRule, index) => {
    if (typeof rule?.pattern !== "string" || rule.pattern.trim() === "") {
      throw new TypeError(`rules[${index}].pattern must be a non-empty string`);
    }
    if (!Array.isArray(rule.owners) || rule.owners.some((owner) => typeof owner !== "string")) {
      throw new TypeError(`rules[${index}].owners must be an array of strings`);
    }
    const owners = rule.owners.map((owner) => owner.trim()).filter((owner) => owner !== "");
    return { pattern: rule.pattern.trim(), owners: sortedUnique(owners), index };
  });
}

function ruleMatches(rule: NormalizedRule, path: string): boolean {
  // A placeholder owner distinguishes "matched a rule without owners" from "no match".
  return matchCodeowners(path, [{ pattern: rule.pattern, owners: ["match"], line: 1 }]).length > 0;
}

function compareFindings(a: CodeownersFinding, b: CodeownersFinding): number {
  return compareStrings(a.path, b.path) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
}

export function auditCodeownersCoverage(
  changedPaths: readonly string[],
  rules: readonly CodeownersCoverageRule[],
): CodeownersFinding[] {
  if (!Array.isArray(changedPaths) || changedPaths.some((path) => typeof path !== "string")) {
    throw new TypeError("changedPaths must be an array of strings");
  }

  const normalizedRules = normalizeRules(rules);
  const paths = sortedUnique(changedPaths.map(normalizePath).filter((path) => path !== ""));
  const findings: CodeownersFinding[] = [];

  for (const path of paths) {
    const matching = normalizedRules.filter((rule) => ruleMatches(rule, path));
    const effective = matching[matching.length - 1];
    if (effective === undefined || effective.owners.length === 0) {
      findings.push({
        kind: "uncovered",
        path,
        owners: [],
        ruleIndexes: effective === undefined ? [] : [effective.index],
      });
      continue;
    }

    const owning = matching.filter((rule) => rule.owners.length > 0);
    const ownerSets = new Set(owning.map((rule) => rule.owners.join("\n")));
    if (ownerSets.size > 1) {
      findings.push({
        kind: "ambiguous",
        path,
        owners: sortedUnique(owning.flatMap((rule) => rule.owners)),
        ruleIndexes: owning.map((rule) => rule.index),
      });
    }

    if (effective.owners.length > 1) {
      findings.push({
        kind: "multi-owner",
        path,
        owners: [...effective.owners],
        ruleIndexes: [effective.index],
      });
    }
  }

  return findings.sort(compareFindings);
}
