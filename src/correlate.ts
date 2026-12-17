// Deterministic correlation of CI failures against the files changed in a PR.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and only compares the paths it is given. The same input always
// produces the same output.

export interface ChangedFile {
  path: string;
  status?: "added" | "modified" | "deleted" | "renamed";
  additions?: number;
  deletions?: number;
}

export interface FailureInput {
  id: string;
  file?: string;
  message: string;
  category?: string;
}

export interface CorrelatedFailure {
  failureId: string;
  matchedFiles: string[];
  score: number;
  relation: "direct" | "same_directory" | "test_counterpart" | "unrelated";
  reason: string;
}

type Relation = CorrelatedFailure["relation"];

const RELATION_SCORES: Readonly<Record<Relation, number>> = {
  direct: 1.0,
  test_counterpart: 0.85,
  same_directory: 0.5,
  unrelated: 0.0,
};

// Each pattern captures the subject name a test file exercises, e.g.
// "foo.test.ts" -> "foo", "test_foo.py" -> "foo", "foo_test.go" -> "foo".
const TEST_FILE_PATTERNS: readonly RegExp[] = [
  /^(.+)\.(?:test|spec)\.[^.]+$/,
  /^test_(.+)\.py$/,
  /^(.+)_test\.[^.]+$/,
];

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function stripExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index <= 0 ? name : name.slice(0, index);
}

function testSubject(name: string): string | null {
  for (const pattern of TEST_FILE_PATTERNS) {
    const match = pattern.exec(name);
    if (match !== null) return match[1];
  }
  return null;
}

function isTestCounterpart(a: string, b: string): boolean {
  const nameA = basename(a);
  const nameB = basename(b);
  const subjectA = testSubject(nameA);
  const subjectB = testSubject(nameB);
  if (subjectA !== null && subjectB === null) {
    return subjectA === stripExtension(nameB);
  }
  if (subjectB !== null && subjectA === null) {
    return subjectB === stripExtension(nameA);
  }
  return false;
}

function relate(failurePath: string, changedPath: string): Relation {
  if (failurePath === changedPath) return "direct";
  if (isTestCounterpart(failurePath, changedPath)) return "test_counterpart";
  if (dirname(failurePath) === dirname(changedPath)) return "same_directory";
  return "unrelated";
}

function describeRelation(
  relation: Relation,
  failurePath: string,
  matchedFiles: readonly string[],
): string {
  const files = matchedFiles.join(", ");
  switch (relation) {
    case "direct":
      return `Failure file ${failurePath} was changed in this PR.`;
    case "test_counterpart":
      return `Failure file ${failurePath} is the test counterpart of changed file(s): ${files}.`;
    case "same_directory":
      return `Failure file ${failurePath} shares a directory with changed file(s): ${files}.`;
    case "unrelated":
      return `No changed file relates to failure file ${failurePath}.`;
  }
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function correlateFailure(
  failure: FailureInput,
  changedPaths: readonly string[],
): CorrelatedFailure {
  const failurePath = normalizePath(failure.file ?? "");
  if (failurePath === "") {
    return {
      failureId: failure.id,
      matchedFiles: [],
      score: RELATION_SCORES.unrelated,
      relation: "unrelated",
      reason: "Failure has no associated file.",
    };
  }

  let best: Relation = "unrelated";
  let matchedFiles: string[] = [];
  for (const changedPath of changedPaths) {
    const relation = relate(failurePath, changedPath);
    if (relation === "unrelated") continue;
    if (RELATION_SCORES[relation] > RELATION_SCORES[best]) {
      best = relation;
      matchedFiles = [changedPath];
    } else if (relation === best) {
      matchedFiles.push(changedPath);
    }
  }

  return {
    failureId: failure.id,
    matchedFiles,
    score: RELATION_SCORES[best],
    relation: best,
    reason: describeRelation(best, failurePath, matchedFiles),
  };
}

export function correlateFailures(
  failures: readonly FailureInput[],
  changedFiles: readonly ChangedFile[],
): CorrelatedFailure[] {
  const changedPaths = [
    ...new Set(
      changedFiles
        .map((changed) => normalizePath(changed.path))
        .filter((path) => path !== ""),
    ),
  ].sort(compareStrings);

  return failures
    .map((failure) => correlateFailure(failure, changedPaths))
    .sort(
      (a, b) => b.score - a.score || compareStrings(a.failureId, b.failureId),
    );
}
