// Audits a repository path set against CODEOWNERS-style ownership rules.
//
// Matching follows GitHub semantics via `owners.ts` (gitignore-style globs,
// last-match-wins). Three kinds of coverage gap are reported:
// - "unowned": the last rule matching a path has no owners, or no rule matches.
// - "multi-owned": a path is matched by two or more owning rules that declare
//   different owner sets, so ownership depends on rule order.
// - "orphaned": a rule matches none of the audited paths.
// Output is deterministic: paths are normalized and de-duplicated, owner lists
// are sorted, and gaps are sorted by kind, subject and rule index. Zero runtime
// dependencies.

import { matchCodeowners } from "./owners.js";

export interface OwnershipRule {
  pattern: string;
  owners: readonly string[];
}

export type OwnershipCoverageGapKind = "unowned" | "multi-owned" | "orphaned";

export interface OwnershipCoverageGap {
  kind: OwnershipCoverageGapKind;
  // The normalized path for "unowned" and "multi-owned"; the rule pattern for "orphaned".
  subject: string;
  // Sorted union of owners declared by the rules in `ruleIndexes`.
  owners: string[];
  // Ascending 0-based indexes into `rules` of the rules involved in the gap.
  ruleIndexes: number[];
}

interface NormalizedRule {
  pattern: string;
  owners: string[];
  index: number;
}

const KIND_ORDER: Record<OwnershipCoverageGapKind, number> = {
  unowned: 0,
  "multi-owned": 1,
  orphaned: 2,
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

function normalizeRules(rules: readonly OwnershipRule[]): NormalizedRule[] {
  if (!Array.isArray(rules)) {
    throw new TypeError("rules must be an array of rules");
  }

  return rules.map((rule: OwnershipRule, index) => {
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

function compareGaps(a: OwnershipCoverageGap, b: OwnershipCoverageGap): number {
  return (
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    compareStrings(a.subject, b.subject) ||
    (a.ruleIndexes[0] ?? -1) - (b.ruleIndexes[0] ?? -1)
  );
}

export function auditPathOwnershipCoverage(
  paths: readonly string[],
  rules: readonly OwnershipRule[],
): OwnershipCoverageGap[] {
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string")) {
    throw new TypeError("paths must be an array of strings");
  }

  const normalizedRules = normalizeRules(rules);
  const normalizedPaths = sortedUnique(paths.map(normalizePath).filter((path) => path !== ""));
  const matchedRuleIndexes = new Set<number>();
  const gaps: OwnershipCoverageGap[] = [];

  for (const path of normalizedPaths) {
    const matching = normalizedRules.filter((rule) => ruleMatches(rule, path));
    for (const rule of matching) matchedRuleIndexes.add(rule.index);

    const effective = matching[matching.length - 1];
    if (effective === undefined || effective.owners.length === 0) {
      gaps.push({
        kind: "unowned",
        subject: path,
        owners: [],
        ruleIndexes: effective === undefined ? [] : [effective.index],
      });
      continue;
    }

    const owning = matching.filter((rule) => rule.owners.length > 0);
    const ownerSets = new Set(owning.map((rule) => rule.owners.join("\n")));
    if (ownerSets.size > 1) {
      gaps.push({
        kind: "multi-owned",
        subject: path,
        owners: sortedUnique(owning.flatMap((rule) => rule.owners)),
        ruleIndexes: owning.map((rule) => rule.index),
      });
    }
  }

  for (const rule of normalizedRules) {
    if (!matchedRuleIndexes.has(rule.index)) {
      gaps.push({
        kind: "orphaned",
        subject: rule.pattern,
        owners: [...rule.owners],
        ruleIndexes: [rule.index],
      });
    }
  }

  return gaps.sort(compareGaps);
}
