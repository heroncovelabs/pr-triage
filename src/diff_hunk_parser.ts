// Extracts changed line ranges per file from unified diffs (`git diff` or
// `diff -u`) so CI annotations can target exactly the lines a PR modified.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies. Hunk headers bound each hunk, so content lines that happen to
// start with "---" or "+++" are handled correctly. Files are reported in input
// order and ranges in ascending line order, so the same input always produces
// the same output.

/** Inclusive 1-based line range. */
export interface LineRange {
  start: number;
  end: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the closing `@@`, usually the enclosing function; "" when absent. */
  section: string;
}

export interface FileHunks {
  /** Post-change path; the pre-change path for deleted files. */
  path: string;
  /** Pre-change path; null for newly added files. */
  oldPath: string | null;
  deleted: boolean;
  hunks: DiffHunk[];
  /** Added lines in post-change numbering, contiguous lines merged. */
  addedRanges: LineRange[];
  /** Removed lines in pre-change numbering, contiguous lines merged. */
  deletedRanges: LineRange[];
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

/** Appends a line to a range list, extending the last range when contiguous. */
function addLine(ranges: LineRange[], line: number): void {
  const last = ranges[ranges.length - 1];
  if (last !== undefined && last.end + 1 === line) last.end = line;
  else ranges.push({ start: line, end: line });
}

interface FileState {
  oldPath: string | null;
  newPath: string | null;
  removed: boolean;
  hunks: DiffHunk[];
  addedRanges: LineRange[];
  deletedRanges: LineRange[];
  /** Whether a `---` line named this file; another `---` starts a new one. */
  sawMarkers: boolean;
}

function newFile(oldPath: string | null, newPath: string | null): FileState {
  return { oldPath, newPath, removed: false, hunks: [], addedRanges: [], deletedRanges: [], sawMarkers: false };
}

function finalize(state: FileState, lineNo: number): FileHunks {
  const path = state.newPath ?? state.oldPath;
  if (path === null) throw new SyntaxError(`File without a path ending on line ${lineNo}`);
  return {
    path,
    oldPath: state.oldPath,
    deleted: state.removed || state.newPath === null,
    hunks: state.hunks,
    addedRanges: state.addedRanges,
    deletedRanges: state.deletedRanges,
  };
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * Parses unified diff text into per-file hunks and changed line ranges.
 * Throws a SyntaxError with the offending line number for hunks outside a
 * file, hunk lines that exceed their header counts, and diffs that end
 * inside a hunk.
 */
export function parseDiffHunks(diffText: string): FileHunks[] {
  const files: FileHunks[] = [];
  let current: FileState | null = null;
  let oldLine = 0;
  let newLine = 0;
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
        addLine(file.addedRanges, newLine);
        newLine += 1;
        newRemaining -= 1;
      } else if (marker === "-") {
        addLine(file.deletedRanges, oldLine);
        oldLine += 1;
        oldRemaining -= 1;
      } else if (marker === " ") {
        oldLine += 1;
        newLine += 1;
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
      const parsed: DiffHunk = {
        oldStart: Number(hunk[1]),
        oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
        newStart: Number(hunk[3]),
        newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
        section: hunk[5],
      };
      current.hunks.push(parsed);
      oldLine = parsed.oldStart;
      newLine = parsed.newStart;
      oldRemaining = parsed.oldLines;
      newRemaining = parsed.newLines;
      continue;
    }

    // Remaining header lines only matter inside a file block.
    if (current === null) continue;
    if (line.startsWith("+++ ")) current.newPath = cleanPath(line.slice(4), "b/");
    else if (line.startsWith("deleted file mode ")) current.removed = true;
    else if (line.startsWith("new file mode ")) current.oldPath = null;
    else if (line.startsWith("rename from ")) current.oldPath = line.slice("rename from ".length);
    else if (line.startsWith("rename to ")) current.newPath = line.slice("rename to ".length);
  }

  if (oldRemaining > 0 || newRemaining > 0) {
    throw new SyntaxError(`Unexpected end of diff inside hunk on line ${lines.length}`);
  }
  if (current !== null) files.push(finalize(current, lines.length));
  return files;
}

/**
 * Returns true when `line` (post-change numbering) was added in `path`, i.e.
 * an annotation on that line lands on a modified PR line.
 */
export function isChangedLine(files: readonly FileHunks[], path: string, line: number): boolean {
  return files.some(
    (file) => file.path === path && file.addedRanges.some((range) => range.start <= line && line <= range.end),
  );
}
