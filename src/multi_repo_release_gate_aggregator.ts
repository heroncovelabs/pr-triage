// Aggregates release-readiness gates across multiple repositories.
//
// Each `RepoGate` reports whether one repository passes tests, passes
// typechecking, and has a clean working tree. A repository is ready for
// release when all three checks pass. The aggregate splits repositories into
// sorted `readyRepos` and `blockedRepos` lists and reports `overallReady`,
// which is true only when every repository is ready.

export interface RepoGate {
  repo: string;
  testsPass: boolean;
  typecheckPass: boolean;
  cleanTree: boolean;
}

export interface AggregateGate {
  repoCount: number;
  readyRepos: string[];
  blockedRepos: string[];
  overallReady: boolean;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeRepoName(repo: unknown): string {
  if (typeof repo !== "string") throw new Error("Gate has a blank repo name");
  const trimmed = repo.trim();
  if (trimmed === "") throw new Error("Gate has a blank repo name");
  return trimmed;
}

function requireBoolean(value: unknown, repo: string, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Gate for repo ${repo} has a non-boolean ${field}`);
  }
  return value;
}

function isReadyGate(gate: RepoGate): boolean {
  return gate.testsPass === true && gate.typecheckPass === true && gate.cleanTree === true;
}

// Builds a release gate for one repository. Repo names are trimmed and must be
// non-blank; the three check flags must be booleans.
export function RepoGate(
  repo: string,
  testsPass: boolean,
  typecheckPass: boolean,
  cleanTree: boolean,
): RepoGate {
  const name = normalizeRepoName(repo);
  return {
    repo: name,
    testsPass: requireBoolean(testsPass, name, "testsPass"),
    typecheckPass: requireBoolean(typecheckPass, name, "typecheckPass"),
    cleanTree: requireBoolean(cleanTree, name, "cleanTree"),
  };
}

// Aggregates `gates` into sorted ready and blocked repo lists. Repo names are
// trimmed; the result does not depend on gate input order. Throws on blank or
// duplicate repo names and on non-boolean check flags. An empty input yields
// `overallReady: true`: there is no blocked repository.
export function aggregateGates(gates: readonly RepoGate[]): AggregateGate {
  if (!Array.isArray(gates)) throw new Error("gates must be an array");

  const seen = new Set<string>();
  const readyRepos: string[] = [];
  const blockedRepos: string[] = [];

  for (const gate of gates) {
    if (gate === null || typeof gate !== "object") throw new Error("Gate must be an object");
    const repo = normalizeRepoName(gate.repo);
    if (seen.has(repo)) throw new Error(`Duplicate gate for repo ${repo}`);
    seen.add(repo);

    const normalized: RepoGate = {
      repo,
      testsPass: requireBoolean(gate.testsPass, repo, "testsPass"),
      typecheckPass: requireBoolean(gate.typecheckPass, repo, "typecheckPass"),
      cleanTree: requireBoolean(gate.cleanTree, repo, "cleanTree"),
    };

    if (isReadyGate(normalized)) readyRepos.push(repo);
    else blockedRepos.push(repo);
  }

  readyRepos.sort(compareStrings);
  blockedRepos.sort(compareStrings);

  return {
    repoCount: readyRepos.length + blockedRepos.length,
    readyRepos,
    blockedRepos,
    overallReady: blockedRepos.length === 0,
  };
}
