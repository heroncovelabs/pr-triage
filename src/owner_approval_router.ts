// Deterministic routing of a PR's changed files to required team approvals.
//
// Each changed file is matched against CODEOWNERS rules (last match wins, see
// ./owners.ts). The team owners of the matching rule form one requirement: an
// approval from any of those teams satisfies the file, as on GitHub. Individual
// users and e-mail owners are ignored; a file with no team owner is reported as
// unowned. The router then picks a minimal set of teams that satisfies every
// requirement, preferring teams that have already approved, and reports which
// of those approvals are still missing.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

import { matchCodeowners } from "./owners.js";
import type { CodeownersRule } from "./owners.js";

export { parseCodeowners } from "./owners.js";
export type { CodeownersRule } from "./owners.js";

export interface ApprovalRoutingInput {
  rules: readonly CodeownersRule[];
  changedFiles: readonly string[];
  /** Teams (`@org/team`) that have already approved the PR. */
  approvals?: readonly string[];
}

export interface FileTeamOwnership {
  path: string;
  /** Team owners of the last matching rule, sorted; empty when unowned. */
  teams: string[];
}

export interface ApprovalRouting {
  files: FileTeamOwnership[];
  /** Minimal set of teams whose approvals together cover every owned file. */
  requiredTeams: string[];
  /** Required teams that have already approved. */
  approvedTeams: string[];
  /** Required teams whose approval is still missing. */
  missingTeams: string[];
  /** Changed files without any team owner. */
  unownedFiles: string[];
  satisfied: boolean;
}

const TEAM_PATTERN = /^@[^/\s]+\/[^/\s]+$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function isCovered(group: readonly string[], selected: ReadonlySet<string>): boolean {
  return group.some((team) => selected.has(team));
}

// Greedily adds the candidate covering the most uncovered groups (ties broken
// alphabetically) until no candidate covers anything more.
function greedyCover(
  groups: readonly string[][],
  candidates: readonly string[],
  selected: Set<string>,
): void {
  for (;;) {
    let best: string | undefined;
    let bestCount = 0;
    for (const team of candidates) {
      if (selected.has(team)) continue;
      const count = groups.filter(
        (group) => !isCovered(group, selected) && group.includes(team),
      ).length;
      if (count > bestCount) {
        best = team;
        bestCount = count;
      }
    }
    if (best === undefined) return;
    selected.add(best);
  }
}

// Drops teams whose removal leaves every group covered, trying the given
// order so that the result is inclusion-minimal and deterministic.
function pruneRedundant(
  groups: readonly string[][],
  selected: Set<string>,
  removalOrder: readonly string[],
): void {
  for (const team of removalOrder) {
    if (!selected.has(team)) continue;
    selected.delete(team);
    if (!groups.every((group) => isCovered(group, selected))) selected.add(team);
  }
}

export function routeRequiredApprovals(input: ApprovalRoutingInput): ApprovalRouting {
  const approvals = new Set(input.approvals ?? []);

  const files = sortedUnique(input.changedFiles).map((path) => ({
    path,
    teams: sortedUnique(
      matchCodeowners(path, input.rules).filter((owner) => TEAM_PATTERN.test(owner)),
    ),
  }));

  const groupsByKey = new Map<string, string[]>();
  for (const file of files) {
    if (file.teams.length > 0) groupsByKey.set(file.teams.join(" "), file.teams);
  }
  const groups = [...groupsByKey.values()];
  const candidates = sortedUnique(groups.flat());
  const approvedCandidates = candidates.filter((team) => approvals.has(team));
  const pendingCandidates = candidates.filter((team) => !approvals.has(team));

  const selected = new Set<string>();
  greedyCover(groups, approvedCandidates, selected);
  greedyCover(groups, pendingCandidates, selected);
  pruneRedundant(groups, selected, [
    ...[...pendingCandidates].reverse(),
    ...[...approvedCandidates].reverse(),
  ]);

  const requiredTeams = sortedUnique(selected);
  const missingTeams = requiredTeams.filter((team) => !approvals.has(team));

  return {
    files,
    requiredTeams,
    approvedTeams: requiredTeams.filter((team) => approvals.has(team)),
    missingTeams,
    unownedFiles: files.filter((file) => file.teams.length === 0).map((file) => file.path),
    satisfied: missingTeams.length === 0,
  };
}
