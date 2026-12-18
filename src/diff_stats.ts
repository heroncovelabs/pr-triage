// Deterministic per-file statistics for unified diffs (`git diff` or `diff -u`).
//
// This module is intentionally self-contained: it has zero runtime
// dependencies. Hunk headers are used to bound each hunk, so content lines
// that happen to start with "---" or "+++" are counted correctly. Files are
// always reported in ordinal path order and ratios are rounded to four
// decimals, so the same input always produces the same output.

export type FileChangeStatus = "added" | "deleted" | "modified" | "renamed";

export interface FileDiffStats {
  /** Post-change path; the pre-change path for deleted files. */
  path: string;
  /** Pre-change path for files with git rename headers; null otherwise. */
  oldPath: string | null;
  status: FileChangeStatus;
  added: number;
  deleted: number;
  /** True for binary patches, whose line counts are always 0. */
  binary: boolean;
  isTest: boolean;
}

export interface DiffStatsSummary {
  /** Per-file statistics sorted by path. */
  files: FileDiffStats[];
  totals: {
    files: number;
    added: number;
    deleted: number;
    binaryFiles: number;
  };
  tests: {
    testFiles: number;
    sourceFiles: number;
    /** Added plus deleted lines in test files. */
    testLines: number;
    /** Added plus deleted lines in non-test files. */
    sourceLines: number;
    /** testFiles / total files; 0 for an empty diff. */
    fileRatio: number;
    /** testLines / all changed lines; 0 when no lines changed. */
    lineRatio: number;
  };
}

const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "__mocks__"]);

/**
 * Heuristically classifies a repository path as test code: anything under a
 * test directory, `*.test.*` / `*.spec.*` / `*_test.*` files, `test_*.py`
 * files and JVM/.NET `*Test(s)` classes.
 */
export function isTestPath(path: string): boolean {
  const segments = path.split("/");
  const base = segments[segments.length - 1];
  if (segments.slice(0, -1).some((segment) => TEST_DIRS.has(segment.toLowerCase()))) return true;
  return (
    /[._-](test|spec)s?\.[^.]+$/i.test(base) ||
    /^test_.+\.py$/.test(base) ||
    /[A-Za-z0-9]Tests?\.(java|kt|scala|cs)$/.test(base)
  );
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Locale-independent ordinal comparison so path ordering is stable everywhere. */
function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Normalises a path from a diff header: drops a trailing tab-separated
 * timestamp, unquotes git-quoted paths and removes the `a/` or `b/` prefix.
 * Returns null for `/dev/null`.
 */
function cleanPath(raw: string, prefix: "a/" | "b/"): string | null {
  let path = raw.split("\t")[0];
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    path = path.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (path === "/dev/null") return null;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Splits the `a/<old> b/<new>` part of a `diff --git` header. */
function splitGitHeader(rest: string): [string, string] {
  // Unrenamed paths are identical, which disambiguates paths containing " b/".
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === " ") {
    const left = rest.slice(0, half);
    const right = rest.slice(half + 1);
    if (left.slice(2) === right.slice(2)) return [left, right];
  }
  const split = rest.lastIndexOf(" b/");
  if (split === -1) return [rest, rest];
  return [rest.slice(0, split), rest.slice(split + 1)];
}

interface FileState {
  oldPath: string | null;
  newPath: string | null;
  created: boolean;
  removed: boolean;
  renamed: boolean;
  binary: boolean;
  added: number;
  deleted: number;
  /** Whether a `---` line (or plain binary notice) named this file; another `---` starts a new one. */
  sawMarkers: boolean;
}

function newFile(oldPath: string | null, newPath: string | null): FileState {
  return {
    oldPath,
    newPath,
    created: false,
    removed: false,
    renamed: false,
    binary: false,
    added: 0,
    deleted: 0,
    sawMarkers: false,
  };
}

function finalize(state: FileState, lineNo: number): FileDiffStats {
  const path = state.newPath ?? state.oldPath;
  if (path === null) throw new SyntaxError(`File without a path ending on line ${lineNo}`);
  let status: FileChangeStatus;
  if (state.created || state.oldPath === null) status = "added";
  else if (state.removed || state.newPath === null) status = "deleted";
  // Only explicit git rename headers count: plain `diff -ru old new` output
  // legitimately uses different `---` and `+++` paths for the same file.
  else if (state.renamed) status = "renamed";
  else status = "modified";
  return {
    path,
    oldPath: status === "renamed" ? state.oldPath : null,
    status,
    added: state.added,
    deleted: state.deleted,
    binary: state.binary,
    isTest: isTestPath(path),
  };
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const BINARY_FILES = /^Binary files (.+) and (.+) differ$/;

/**
 * Parses unified diff text into per-file added/deleted line counts, binary
 * patch flags and test-versus-source ratios. Throws a SyntaxError with the
 * offending line number for hunks outside a file, hunk lines that exceed
 * their header counts, and diffs that end inside a hunk.
 */
export function parseUnifiedDiffStats(diffText: string): DiffStatsSummary {
  const files: FileDiffStats[] = [];
  let current: FileState | null = null;
  let oldRemaining = 0;
  let newRemaining = 0;

  const lines = diffText.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    if (oldRemaining > 0 || newRemaining > 0) {
      const file = current!;
      const marker = line[0] ?? " ";
      if (marker === "\\") continue;
      if ((marker === "+" || marker === " ") && newRemaining === 0) {
        throw new SyntaxError(`Hunk line exceeds header counts on line ${lineNo}`);
      }
      if ((marker === "-" || marker === " ") && oldRemaining === 0) {
        throw new SyntaxError(`Hunk line exceeds header counts on line ${lineNo}`);
      }
      if (marker === "+") {
        file.added += 1;
        newRemaining -= 1;
      } else if (marker === "-") {
        file.deleted += 1;
        oldRemaining -= 1;
      } else if (marker === " ") {
        oldRemaining -= 1;
        newRemaining -= 1;
      } else {
        throw new SyntaxError(`Unexpected line inside hunk on line ${lineNo}: ${JSON.stringify(line)}`);
      }
      continue;
    }

    if (line.startsWith("diff --git ")) {
      if (current !== null) files.push(finalize(current, lineNo - 1));
      const [oldRaw, newRaw] = splitGitHeader(line.slice("diff --git ".length));
      current = newFile(cleanPath(oldRaw, "a/"), cleanPath(newRaw, "b/"));
      continue;
    }

    if (line.startsWith("--- ")) {
      // Without a `diff --git` header, each `---` line starts a new file.
      if (current === null || current.sawMarkers) {
        if (current !== null) files.push(finalize(current, lineNo - 1));
        current = newFile(null, null);
      }
      current.oldPath = cleanPath(line.slice(4), "a/");
      current.sawMarkers = true;
      continue;
    }

    const hunk = HUNK_HEADER.exec(line);
    if (hunk !== null) {
      if (current === null) throw new SyntaxError(`Hunk outside of a file on line ${lineNo}`);
      oldRemaining = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      continue;
    }

    const binary = BINARY_FILES.exec(line);
    if (binary !== null) {
      // Plain `diff` reports binary files without any preceding file header.
      if (current === null || current.sawMarkers) {
        if (current !== null) files.push(finalize(current, lineNo - 1));
        current = newFile(cleanPath(binary[1], "a/"), cleanPath(binary[2], "b/"));
        current.sawMarkers = true;
      }
      current.binary = true;
      continue;
    }

    // Remaining header lines only matter inside a file block.
    if (current === null) continue;
    const file = current;
    if (line.startsWith("+++ ")) file.newPath = cleanPath(line.slice(4), "b/");
    else if (line.startsWith("new file mode ")) file.created = true;
    else if (line.startsWith("deleted file mode ")) file.removed = true;
    else if (line.startsWith("rename from ")) {
      file.oldPath = line.slice("rename from ".length);
      file.renamed = true;
    } else if (line.startsWith("rename to ")) {
      file.newPath = line.slice("rename to ".length);
      file.renamed = true;
    } else if (line === "GIT binary patch") file.binary = true;
  }

  if (oldRemaining > 0 || newRemaining > 0) {
    throw new SyntaxError(`Unexpected end of diff inside hunk on line ${lines.length}`);
  }
  if (current !== null) files.push(finalize(current, lines.length));

  // Array#sort is stable, so repeated paths keep their input order.
  files.sort((a, b) => comparePaths(a.path, b.path));

  let added = 0;
  let deleted = 0;
  let binaryFiles = 0;
  let testFiles = 0;
  let testLines = 0;
  for (const f of files) {
    added += f.added;
    deleted += f.deleted;
    if (f.binary) binaryFiles += 1;
    if (f.isTest) {
      testFiles += 1;
      testLines += f.added + f.deleted;
    }
  }
  const changedLines = added + deleted;

  return {
    files,
    totals: { files: files.length, added, deleted, binaryFiles },
    tests: {
      testFiles,
      sourceFiles: files.length - testFiles,
      testLines,
      sourceLines: changedLines - testLines,
      fileRatio: files.length === 0 ? 0 : round4(testFiles / files.length),
      lineRatio: changedLines === 0 ? 0 : round4(testLines / changedLines),
    },
  };
}
