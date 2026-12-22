// Deterministic mapping of changed repository paths to candidate test files.
//
// There is no import graph: a candidate test file is selected for a changed
// path when any of these rules holds.
//
//   Identity rule
//     The changed path is the test file itself.
//
//   Directory rule
//     The changed path sits in the directory that holds the test file or in a
//     directory below it. Directories match whole segments only, so
//     `src/foo/a.ts` selects `src/foo/a.test.ts` while `src/foobar/a.ts` does
//     not. A test file at the repository root has no directory and is never
//     selected by this rule (it would otherwise match every change).
//
//   Stem-prefix rule
//     The changed file's stem starts with the test file's stem. A stem is the
//     base name up to its first dot: `render` for `tests/render.test.ts`,
//     `render_table` for `src/render_table.ts`. Comparison is case-sensitive,
//     and dot-files such as `.env` have no stem and never match by stem.
//
// Paths are normalized before comparison: surrounding whitespace is trimmed,
// backslashes become slashes, empty and "." segments are dropped and ".."
// pops the previous segment. Blank entries and paths that climb above the
// repository root are ignored. Duplicates collapse after normalization.
//
// Output ordering is stable: test files, the changed paths under each test,
// and unmatched paths are all sorted by UTF-16 code units, so the result does
// not depend on input order. Inputs are never mutated and the module has zero
// runtime dependencies.

export interface TestImpactMap {
  /** Selected test files, sorted. */
  readonly tests: readonly string[];
  /** Selected test file -> sorted changed paths that select it. */
  readonly reasons: Readonly<Record<string, readonly string[]>>;
  /** Changed paths that select no candidate test file, sorted. */
  readonly unmatched: readonly string[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Returns the normalized path, or null when it is blank or escapes the root.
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
  return segments.length === 0 ? null : segments.join("/");
}

// Normalizes, de-duplicates and sorts a list of raw paths.
function normalizeAll(rawPaths: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of rawPaths) {
    const path = typeof raw === "string" ? normalizePath(raw) : null;
    if (path !== null) unique.add(path);
  }
  return [...unique].sort(compareCodeUnits);
}

// Text before the first dot of a base name; empty for dot-files.
function stemOf(baseName: string): string {
  const dot = baseName.indexOf(".");
  return dot === -1 ? baseName : baseName.slice(0, dot);
}

function splitPath(path: string): { directory: string; stem: string } {
  const slash = path.lastIndexOf("/");
  return {
    directory: slash === -1 ? "" : path.slice(0, slash),
    stem: stemOf(path.slice(slash + 1)),
  };
}

function selectsTest(changed: string, test: string): boolean {
  if (changed === test) return true;
  const changedParts = splitPath(changed);
  const testParts = splitPath(test);
  if (
    testParts.directory !== "" &&
    (changedParts.directory === testParts.directory ||
      changedParts.directory.startsWith(`${testParts.directory}/`))
  ) {
    return true;
  }
  return testParts.stem !== "" && changedParts.stem.startsWith(testParts.stem);
}

/**
 * Maps changed repository paths to the candidate test files that should run.
 *
 * @param changedPaths Changed repository-relative paths.
 * @param candidateTests Test files that may be selected.
 */
export function mapTestImpactFiles(
  changedPaths: readonly string[],
  candidateTests: readonly string[],
): TestImpactMap {
  const changed = normalizeAll(changedPaths);
  const candidates = normalizeAll(candidateTests);

  const reasons: Record<string, string[]> = {};
  const tests: string[] = [];
  const matched = new Set<string>();
  for (const test of candidates) {
    const causes = changed.filter((path) => selectsTest(path, test));
    if (causes.length === 0) continue;
    tests.push(test);
    reasons[test] = causes;
    for (const path of causes) matched.add(path);
  }
  const unmatched = changed.filter((path) => !matched.has(path));
  return { tests, reasons, unmatched };
}
