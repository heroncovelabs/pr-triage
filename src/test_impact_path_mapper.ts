// Deterministic mapping of changed paths to candidate test files.
//
// Given repository-relative changed paths and candidate test files, this
// module decides which tests should run. There is no import graph; test file
// names and locations carry the ownership. A candidate test file is selected
// for a changed path when either rule holds:
//
//   Directory rule
//     The changed path is the test file, sits in the directory that holds the
//     test file, or sits below that directory. Directories match whole
//     segments only, so `src/foo/a.ts` selects `src/foo/a.test.ts` while
//     `src/bar/foo.ts` and `src/footprint/a.ts` never select it.
//     A test file inside a deeper directory (`src/foo/bar.test.ts`,
//     `tests/unit/a.test.ts`) also follows the files of the directories
//     leading to its own, from the top-level directory down:
//     `src/foo/bar.test.ts` follows `src/a.ts` and `src/foo/b.ts`.
//
//   Stem-prefix rule
//     The test stem starts the changed file's stem. The test stem is the
//     test base name up to its first dot (`render` in
//     `tests/render.test.ts`, `app` in `tests/app.spec.tsx`, `index` in
//     `tests/index`). The changed stem is the changed base name up to its
//     first dot (`render_table` in `src/render_table.ts`, `render` in
//     `src/render.tsx`, `app_config` in `src/app_config.json`). A changed file
//     whose stem is exactly the test stem selects the test only when it is a
//     plain file directly in a top-level directory (`tests/render.ts` for
//     `tests/render.test.ts`); a same-name file deeper down is left to the
//     directory rule. Names are compared case-sensitively, directory names
//     never contribute a stem, and a dot-file such as `.env` has no stem.
//
// Rules:
//   - Duplicate candidate test files collapse and keep the first spelling.
//   - Paths are compared after normalization: trimmed, backslashes become
//     slashes, empty and "." segments are dropped, ".." pops the previous
//     segment, a root prefix ("/" or "./") is dropped, and text is
//     NFC-normalized. Blank entries and relative paths whose ".." climbs above
//     the repository root are ignored.
//   - A changed path is "used" when it selects at least one candidate test
//     file and "unused" otherwise; a changed path that is already a candidate
//     test is used by that test.
//   - The result holds no empty suggestions: `tests` lists only the candidate
//     test files that at least one changed path selects. `unused` holds the
//     sorted, de-duplicated changed paths that select no candidate as stable
//     diagnostics, one line per path.
//   - Candidate test files and changed paths are sorted with the `<` string
//     order (UTF-16 code units) of their normalized spelling, so the result
//     does not depend on input order.
//   - Inputs are never mutated. The module has zero runtime dependencies.

export interface TestImpactMap {
  // Candidate test file -> sorted, de-duplicated changed paths (normalized)
  // that select it. Candidate files that no changed path selects are absent;
  // keys are sorted with `<`.
  readonly tests: Readonly<Record<string, readonly string[]>>;
  // Normalized changed paths that select no candidate test file,
  // de-duplicated and sorted with `<`.
  readonly unused: readonly string[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Normalizes a repository path without touching the filesystem. Returns null
// for input that collapses to nothing and for relative paths that climb above
// the repository root.
function normalizePath(raw: string): string | null {
  const segments: string[] = [];
  for (const part of raw.trim().replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  if (segments.length === 0) return null;
  return segments.join("/").normalize("NFC");
}

// The stem of a file name: the text before its first dot, or the whole name
// when it has none. A dot-file such as `.env` has no stem; the empty result
// never takes part in a stem match.
function stemOf(baseName: string): string {
  const dot = baseName.indexOf(".");
  return dot === 0 ? "" : dot === -1 ? baseName : baseName.slice(0, dot);
}

// Directory path segments of a normalized path.
function segmentsOf(path: string): string[] {
  return path === "" ? [] : path.split("/");
}

// True when `parent` (a segment list) is a whole-segment prefix of `child`.
function startsWithSegments(child: readonly string[], parent: readonly string[]): boolean {
  if (parent.length > child.length) return false;
  for (let i = 0; i < parent.length; i++) {
    if (parent[i] !== child[i]) return false;
  }
  return true;
}

// True when the changed path selects the test file by the directory rule.
//
// The test file follows every changed file in the directory that holds it
// and below it. A test file inside a deeper directory (two or more segments,
// as in `src/foo/bar.test.ts` or `tests/unit/a.test.ts`) also follows the
// files that sit directly in a directory leading to its own, from the
// top-level directory down. Whole segments only.
function inTestDirectory(
  changedDirectory: readonly string[],
  testDirectory: readonly string[],
): boolean {
  if (startsWithSegments(changedDirectory, testDirectory)) return true;
  if (testDirectory.length === 0) return false;
  for (let length = 1; length < testDirectory.length; length++) {
    if (changedDirectory.length === length && startsWithSegments(testDirectory, changedDirectory)) {
      return true;
    }
  }
  return false;
}

// True when a changed path selects a candidate test file.
//
// Directory rule: see `inTestDirectory`, plus the changed path being the test
// file itself, wherever it lives.
//
// Stem-prefix rule: the test stem starts the changed file's stem. The test
// stem is the test base name up to its first dot; the changed stem is the
// changed base name up to its first dot. A changed file whose stem is exactly
// the test stem selects the test too, but only when it is a plain file
// directly in a top-level directory (`tests/render.ts` for
// `tests/render.test.ts`), where the directory rule cannot reach. Directory
// names never contribute a stem, and a dot-file has no stem.
function selectsTest(changed: string, test: string): boolean {
  if (changed === test) return true;

  const changedParts = segmentsOf(changed);
  const testParts = segmentsOf(test);
  const changedDirectory = changedParts.slice(0, -1);
  const testDirectory = testParts.slice(0, -1);

  if (inTestDirectory(changedDirectory, testDirectory)) return true;
  if (changedDirectory.length === 0) return false;

  const testStem = stemOf(testParts[testParts.length - 1]);
  const changedStem = stemOf(changedParts[changedParts.length - 1]);
  if (testStem === "" || !changedStem.startsWith(testStem)) return false;
  if (changedStem.length > testStem.length) return true;
  // Same stem in another directory: only a plain top-level file matches.
  return changedDirectory.length === 1 && changedParts.length === 2;
}

/**
 * Maps changed source paths to the candidate test files that should run.
 *
 * @param changedPaths Changed repository-relative paths. Blank entries and
 *   relative paths that resolve above the repository root are ignored.
 * @param testFiles Candidate test files. Entries that normalize to nothing or
 *   resolve above the repository root are ignored; the first spelling of a
 *   duplicated test file wins.
 */
export function mapTestImpact(
  changedPaths: readonly string[],
  testFiles: readonly string[],
): TestImpactMap {
  const tests: string[] = [];
  const knownTests = new Set<string>();
  for (const raw of testFiles) {
    const test = normalizePath(raw);
    if (test === null || knownTests.has(test)) continue;
    knownTests.add(test);
    tests.push(test);
  }
  tests.sort(compareCodeUnits);

  // Sort and de-duplicate the changed paths once; walking them in this order
  // keeps every cause list and the diagnostics sorted without extra passes.
  const changed = new Set<string>();
  for (const raw of changedPaths) {
    const path = normalizePath(raw);
    if (path !== null) changed.add(path);
  }

  const causes = new Map<string, string[]>(tests.map((test) => [test, []]));
  const unused: string[] = [];
  for (const path of [...changed].sort(compareCodeUnits)) {
    let used = false;
    for (const test of tests) {
      if (!selectsTest(path, test)) continue;
      (causes.get(test) as string[]).push(path);
      used = true;
    }
    if (!used) unused.push(path);
  }

  const selected: Record<string, readonly string[]> = {};
  for (const test of tests) {
    const affectedBy = causes.get(test) as string[];
    if (affectedBy.length > 0) selected[test] = affectedBy;
  }
  return { tests: selected, unused };
}
