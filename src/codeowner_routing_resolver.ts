// Resolves CODEOWNERS routing rules against changed file paths.
//
// Matching follows GitHub semantics via `owners.ts` (gitignore-style globs,
// last-match-wins). For every changed path the resolver reports the owning
// review teams; output is deterministic: paths are normalized, de-duplicated
// and sorted, and each team list is de-duplicated and sorted. Zero runtime
// dependencies.

import { type CodeownersRule, matchCodeowners, parseCodeowners } from "./owners.js";

export interface CodeownerRoutingRule {
  pattern: string;
  owners: readonly string[];
}

export interface CodeownerRoute {
  path: string;
  // Sorted, de-duplicated owners of the last matching rule; empty if unowned.
  teams: string[];
}

export interface CodeownerRoutingResult {
  routes: CodeownerRoute[];
  // Sorted union of every team that owns at least one changed path.
  teams: string[];
  // Sorted changed paths that no rule assigns an owner to.
  unownedPaths: string[];
}

export interface CodeownerRoutingResolverTool {
  rules: CodeownersRule[];
  resolve: (paths: readonly string[]) => CodeownerRoutingResult;
}

// Rules may be given as raw CODEOWNERS text or as structured pattern/owners rules.
export type CodeownerRoutingRulesInput = string | readonly CodeownerRoutingRule[];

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

function toCodeownersRules(input: CodeownerRoutingRulesInput): CodeownersRule[] {
  if (typeof input === "string") return parseCodeowners(input);
  if (!Array.isArray(input)) {
    throw new TypeError("rules must be CODEOWNERS text or an array of rules");
  }

  return input.map((rule: CodeownerRoutingRule, index) => {
    if (typeof rule?.pattern !== "string" || rule.pattern.trim() === "") {
      throw new TypeError(`rules[${index}].pattern must be a non-empty string`);
    }
    if (!Array.isArray(rule.owners) || rule.owners.some((owner) => typeof owner !== "string")) {
      throw new TypeError(`rules[${index}].owners must be an array of strings`);
    }
    const owners = rule.owners.map((owner) => owner.trim()).filter((owner) => owner !== "");
    return { pattern: rule.pattern.trim(), owners: [...new Set(owners)], line: index + 1 };
  });
}

function resolveWithRules(
  rules: readonly CodeownersRule[],
  paths: readonly string[],
): CodeownerRoutingResult {
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string")) {
    throw new TypeError("paths must be an array of strings");
  }

  const normalized = sortedUnique(paths.map(normalizePath).filter((path) => path !== ""));
  const routes = normalized.map((path) => ({
    path,
    teams: sortedUnique(matchCodeowners(path, rules)),
  }));

  return {
    routes,
    teams: sortedUnique(routes.flatMap((route) => route.teams)),
    unownedPaths: routes.filter((route) => route.teams.length === 0).map((route) => route.path),
  };
}

export function resolveCodeownerRouting(
  rules: CodeownerRoutingRulesInput,
  paths: readonly string[],
): CodeownerRoutingResult {
  return resolveWithRules(toCodeownersRules(rules), paths);
}

// Validates and parses `rules` once and binds them to a resolver.
// `tool.resolve(paths)` returns the same result as
// `resolveCodeownerRouting(rules, paths)`; invalid rules throw here.
export function buildCodeownerRoutingResolverTool(
  rules: CodeownerRoutingRulesInput,
): CodeownerRoutingResolverTool {
  const bound = toCodeownersRules(rules);
  return {
    rules: bound,
    resolve: (paths: readonly string[]) => resolveWithRules(bound, paths),
  };
}
