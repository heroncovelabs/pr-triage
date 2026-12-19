// Deterministic blame matrix for PR triage.
//
// Correlates failing tests against the files changed in a PR and the
// code-owner teams of those files, so reviewers can see at a glance which
// team's change most likely broke which test. Builds on `correlate.ts` and
// `owners.ts`; zero runtime dependencies. The same input always produces the
// same output, independent of input ordering.

import {
  correlateFailures,
  type ChangedFile,
  type CorrelatedFailure,
  type FailureInput,
} from "./correlate.js";
import { matchCodeowners, type CodeownersRule } from "./owners.js";

// Pseudo-team for changed files no CODEOWNERS rule claims.
export const UNOWNED_TEAM = "(unowned)";

export interface BlameCell {
  file: string;
  relation: CorrelatedFailure["relation"];
  score: number;
  teams: string[];
}

export interface BlameRow {
  failureId: string;
  // Non-unrelated correlations only, sorted by file path.
  cells: BlameCell[];
  // Teams owning any file in `cells`, sorted.
  teams: string[];
  score: number;
}

export interface TeamBlame {
  team: string;
  failureIds: string[];
  files: string[];
  // Highest correlation score of any failure blamed on this team.
  maxScore: number;
}

export interface BlameMatrix {
  failureIds: string[];
  files: string[];
  teams: string[];
  // Sorted by score descending, then failure id.
  rows: BlameRow[];
  // Sorted by failure count descending, then max score descending, then team.
  teamBlame: TeamBlame[];
  // Failures not correlated with any changed file, sorted.
  unattributed: string[];
}

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function ownersOf(path: string, rules: readonly CodeownersRule[]): string[] {
  const owners = matchCodeowners(path, rules);
  return owners.length === 0 ? [UNOWNED_TEAM] : sortedUnique(owners);
}

export function buildBlameMatrix(
  failures: readonly FailureInput[],
  changedFiles: readonly ChangedFile[],
  rules: readonly CodeownersRule[] = [],
): BlameMatrix {
  const files = sortedUnique(
    changedFiles.map((changed) => normalizePath(changed.path)).filter((path) => path !== ""),
  );
  const fileTeams = new Map(files.map((file) => [file, ownersOf(file, rules)]));

  const rows: BlameRow[] = correlateFailures(failures, changedFiles).map((correlated) => {
    const cells = [...correlated.matchedFiles].sort(compareStrings).map((file) => ({
      file,
      relation: correlated.relation,
      score: correlated.score,
      teams: fileTeams.get(file) ?? [UNOWNED_TEAM],
    }));
    return {
      failureId: correlated.failureId,
      cells,
      teams: sortedUnique(cells.flatMap((cell) => cell.teams)),
      score: correlated.score,
    };
  });

  const byTeam = new Map<string, { failureIds: Set<string>; files: Set<string>; maxScore: number }>();
  for (const row of rows) {
    for (const cell of row.cells) {
      for (const team of cell.teams) {
        const entry = byTeam.get(team) ?? { failureIds: new Set(), files: new Set(), maxScore: 0 };
        entry.failureIds.add(row.failureId);
        entry.files.add(cell.file);
        entry.maxScore = Math.max(entry.maxScore, cell.score);
        byTeam.set(team, entry);
      }
    }
  }

  const teamBlame: TeamBlame[] = [...byTeam]
    .map(([team, entry]) => ({
      team,
      failureIds: sortedUnique(entry.failureIds),
      files: sortedUnique(entry.files),
      maxScore: entry.maxScore,
    }))
    .sort(
      (a, b) =>
        b.failureIds.length - a.failureIds.length ||
        b.maxScore - a.maxScore ||
        compareStrings(a.team, b.team),
    );

  return {
    failureIds: sortedUnique(failures.map((failure) => failure.id)),
    files,
    teams: sortedUnique([...fileTeams.values()].flat()),
    rows,
    teamBlame,
    unattributed: sortedUnique(
      rows.filter((row) => row.cells.length === 0).map((row) => row.failureId),
    ),
  };
}
