// Deterministic ranking of suspect PR commits against failing test stack traces.
//
// Each commit is scored by how well the files and symbols it touched overlap
// with the frames of the failing stack traces. The module has zero runtime
// dependencies and the same input always produces the same output.

export interface SuspectCommit {
  sha: string;
  message?: string;
  files: readonly string[];
  // Names of functions, methods, or classes the commit changed.
  symbols?: readonly string[];
}

export interface FailingTrace {
  testId: string;
  stack: string;
}

export interface StackFrame {
  file: string;
  line: number;
  symbol?: string;
}

export interface RankedSuspect {
  sha: string;
  score: number;
  pathScore: number;
  symbolScore: number;
  matchedFiles: string[];
  matchedSymbols: string[];
  matchedTests: string[];
}

type PathRelation = "exact" | "same_directory" | "none";

const PATH_RELATION_SCORES: Readonly<Record<PathRelation, number>> = {
  exact: 1.0,
  same_directory: 0.25,
  none: 0.0,
};

export const PATH_WEIGHT = 0.6;
export const SYMBOL_WEIGHT = 0.4;

// `at fn (file:line:col)`, `at file:line:col`, `at async fn (file:line:col)`.
const NODE_FRAME = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+)(?::\d+)?\)?\s*$/;
// `File "file", line N, in fn`.
const PYTHON_FRAME = /^\s*File "(.+?)", line (\d+)(?:, in (.+?))?\s*$/;

const IGNORED_SYMBOLS: ReadonlySet<string> = new Set([
  "<anonymous>",
  "<module>",
  "Object.<anonymous>",
]);

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/^file:\/\//, "")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function isIgnoredFrameFile(file: string): boolean {
  return file.startsWith("node:") || file.includes("/node_modules/") || file.startsWith("node_modules/");
}

function cleanSymbol(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const symbol = raw.replace(/^(?:async|new)\s+/, "").replace(/\s+\[as [^\]]+\]$/, "").trim();
  return symbol === "" || IGNORED_SYMBOLS.has(symbol) ? undefined : symbol;
}

function makeFrame(file: string, line: string, symbol: string | undefined): StackFrame {
  const frame: StackFrame = { file: normalizePath(file), line: Number(line) };
  const cleaned = cleanSymbol(symbol);
  if (cleaned !== undefined) frame.symbol = cleaned;
  return frame;
}

// Extracts frames from Node/V8 and Python stack traces, skipping runtime
// internals and third-party (node_modules) frames.
export function parseStackFrames(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.replace(/\r\n?/g, "\n").split("\n")) {
    const node = NODE_FRAME.exec(line);
    const python = node === null ? PYTHON_FRAME.exec(line) : null;
    const frame =
      node !== null
        ? makeFrame(node[2], node[3], node[1])
        : python !== null
          ? makeFrame(python[1], python[2], python[3])
          : null;
    if (frame !== null && frame.file !== "" && !isIgnoredFrameFile(frame.file)) {
      frames.push(frame);
    }
  }
  return frames;
}

// Frame paths are often absolute (`/ci/repo/src/foo.ts`) while commit paths are
// repository-relative (`src/foo.ts`), so a suffix on a segment boundary counts.
function pathEndsWith(path: string, suffix: string): boolean {
  return path === suffix || path.endsWith(`/${suffix}`);
}

function relatePath(framePath: string, changedPath: string): PathRelation {
  if (pathEndsWith(framePath, changedPath)) return "exact";
  const changedDir = dirname(changedPath);
  if (changedDir !== "" && pathEndsWith(dirname(framePath), changedDir)) {
    return "same_directory";
  }
  return "none";
}

// A frame symbol such as `Parser.parse` matches a changed symbol named either
// `Parser.parse` or `parse`.
function symbolCandidates(symbol: string): string[] {
  const last = symbol.slice(symbol.lastIndexOf(".") + 1);
  return last === symbol ? [symbol] : [symbol, last];
}

interface TraceMatch {
  pathScore: number;
  files: string[];
  symbols: string[];
}

function matchTrace(
  frames: readonly StackFrame[],
  changedPaths: readonly string[],
  changedSymbols: ReadonlySet<string>,
): TraceMatch {
  let best: PathRelation = "none";
  let files = new Set<string>();
  const symbols = new Set<string>();

  for (const frame of frames) {
    for (const changedPath of changedPaths) {
      const relation = relatePath(frame.file, changedPath);
      if (relation === "none") continue;
      if (PATH_RELATION_SCORES[relation] > PATH_RELATION_SCORES[best]) {
        best = relation;
        files = new Set([changedPath]);
      } else if (relation === best) {
        files.add(changedPath);
      }
    }
    if (frame.symbol !== undefined) {
      for (const candidate of symbolCandidates(frame.symbol)) {
        if (changedSymbols.has(candidate)) symbols.add(candidate);
      }
    }
  }

  return {
    pathScore: PATH_RELATION_SCORES[best],
    files: [...files],
    symbols: [...symbols],
  };
}

function rankCommit(
  commit: SuspectCommit,
  traces: ReadonlyArray<{ testId: string; frames: StackFrame[] }>,
): RankedSuspect {
  const changedPaths = [
    ...new Set(commit.files.map(normalizePath).filter((path) => path !== "")),
  ];
  const changedSymbols = new Set(
    (commit.symbols ?? []).map((symbol) => symbol.trim()).filter((symbol) => symbol !== ""),
  );

  let pathTotal = 0;
  let symbolTotal = 0;
  const matchedFiles = new Set<string>();
  const matchedSymbols = new Set<string>();
  const matchedTests = new Set<string>();

  for (const trace of traces) {
    const match = matchTrace(trace.frames, changedPaths, changedSymbols);
    pathTotal += match.pathScore;
    if (match.symbols.length > 0) symbolTotal += 1;
    match.files.forEach((file) => matchedFiles.add(file));
    match.symbols.forEach((symbol) => matchedSymbols.add(symbol));
    if (match.pathScore > 0 || match.symbols.length > 0) matchedTests.add(trace.testId);
  }

  const pathScore = traces.length === 0 ? 0 : pathTotal / traces.length;
  const symbolScore = traces.length === 0 ? 0 : symbolTotal / traces.length;

  return {
    sha: commit.sha,
    score: round(PATH_WEIGHT * pathScore + SYMBOL_WEIGHT * symbolScore),
    pathScore: round(pathScore),
    symbolScore: round(symbolScore),
    matchedFiles: [...matchedFiles].sort(compareStrings),
    matchedSymbols: [...matchedSymbols].sort(compareStrings),
    matchedTests: [...matchedTests].sort(compareStrings),
  };
}

// Ranks commits by score descending, then sha ascending. Path and symbol scores
// are averaged over all failing traces, so a commit implicated by every failure
// outranks one implicated by a single failure.
export function rankSuspectCommits(
  commits: readonly SuspectCommit[],
  traces: readonly FailingTrace[],
): RankedSuspect[] {
  const parsed = traces.map((trace) => ({
    testId: trace.testId,
    frames: parseStackFrames(trace.stack),
  }));
  return commits
    .map((commit) => rankCommit(commit, parsed))
    .sort((a, b) => b.score - a.score || compareStrings(a.sha, b.sha));
}
