// Deterministic suspect-commit ranking for an automated `git bisect` run.
//
// This module takes the candidate commits between a known-good and a known-bad
// revision together with a failure trace (the files and symbols named by the
// failing tests, plus the test identifiers themselves) and returns every
// candidate ordered from most to least suspicious, with an explicit score for
// each commit.
//
// Each commit is scored on two independent axes:
//
//   - touched-path score: how closely the files the commit changed overlap the
//     paths named by the trace (exact file, same directory, or none);
//   - changed-symbol score: whether the functions, methods, classes or other
//     symbols the commit changed appear in the trace.
//
// Both axes are averaged across the trace entries so a commit implicated by
// every failing entry outranks one implicated by a single entry, then combined
// with fixed weights:
//
//   score = PATH_WEIGHT * pathScore + SYMBOL_WEIGHT * symbolScore
//
// Ranking is deterministic: higher scores come first, ties are broken by the
// commit sha in ascending ordinal order, and the input arrays are never
// mutated or reordered. Zero runtime dependencies beyond the sibling modules
// already in this repository; no network, no filesystem access, no clock.
//
// Example:
//
//   rankAutoBisectSuspects(
//     [
//       { sha: "b2", files: ["src/parsers.ts"], symbols: ["parse"] },
//       { sha: "a1", files: ["docs/readme.md"] },
//     ],
//     { entries: [{ testId: "parsers > parses", stack: "    at Parser.parse (/repo/src/parsers.ts:42:11)" }] },
//   );
//   // => [{ sha: "b2", score: 1, ... }, { sha: "a1", score: 0, ... }]

import { parseStackFrames } from "./bisect_suspect_commits.js";
import type { StackFrame } from "./bisect_suspect_commits.js";

export type { StackFrame } from "./bisect_suspect_commits.js";

/** A candidate commit that an automated bisect may land on. */
export interface SuspectCommit {
  /** Commit identifier; used as the tie-breaker when scores are equal. */
  sha: string;
  /** Optional commit subject, carried through to the ranked result. */
  message?: string;
  /** Repository-relative paths the commit touched. */
  files: readonly string[];
  /** Names of the functions, methods, classes or other symbols the commit changed. */
  symbols?: readonly string[];
}

/** One failing test contributing evidence to the ranking. */
export interface BisectTraceEntry {
  /** Identifier of the failing test, for example `parsers > parses dates`. */
  testId: string;
  /**
   * Raw stack trace text of the failure. V8/Node (`    at fn (file:line:col)`)
   * and Python (`  File "file", line N, in fn`) frames are understood; runtime
   * internals, `node_modules` frames and anonymous frames are skipped.
   */
  stack: string;
}

/** Evidence supplied to the ranker: one or more failing trace entries. */
export interface BisectTrace {
  entries: readonly BisectTraceEntry[];
}

/** A ranked suspect commit, ordered by descending score then ascending sha. */
export interface RankedBisectSuspect {
  /** Commit identifier. */
  sha: string;
  /** Combined weighted score: `PATH_WEIGHT * pathScore + SYMBOL_WEIGHT * symbolScore`. */
  score: number;
  /** Fraction (0-1) of trace entries whose failure path matched a touched file. */
  pathScore: number;
  /** Fraction (0-1) of trace entries whose failure symbol matched a changed symbol. */
  symbolScore: number;
  /** Touched files that matched the trace, normalised, unique and sorted. */
  matchedFiles: string[];
  /** Changed symbols that matched the trace, unique and sorted. */
  matchedSymbols: string[];
  /** Test ids of the trace entries this commit matched, unique and sorted. */
  matchedTests: string[];
  /** Commit subject copied from the input commit, present only when the commit had one. */
  message?: string;
}

/** Optional scoring controls. */
export interface RankAutoBisectOptions {
  /** Weight of the touched-path score. Defaults to {@link PATH_WEIGHT}. */
  pathWeight?: number;
  /** Weight of the changed-symbol score. Defaults to {@link SYMBOL_WEIGHT}. */
  symbolWeight?: number;
}

type PathRelation = "exact" | "same_directory" | "none";

const PATH_RELATION_SCORES: Readonly<Record<PathRelation, number>> = {
  exact: 1,
  same_directory: 0.25,
  none: 0,
};

/** Weight applied to the touched-path score in the combined score. */
export const PATH_WEIGHT = 0.6;
/** Weight applied to the changed-symbol score in the combined score. */
export const SYMBOL_WEIGHT = 0.4;

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

// Commit paths are repository-relative; trace frames are frequently absolute
// and may arrive as `file://` URLs or with Windows separators.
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

// `parseStackFrames` keeps `file://` URLs verbatim, which would never match a
// repository-relative commit path, so URLs are rewritten to plain paths first.
function rewriteFileUrls(stack: string): string {
  return stack.replace(/file:\/\//g, "");
}

/**
 * Parses the stack frames of a failing trace, keeping only application frames.
 *
 * V8/Node frames and Python frames are understood. `file://` URLs and Windows
 * separators are normalised to forward-slash paths. Runtime internals
 * (`node:`), third-party `node_modules` frames and anonymous frames
 * (`<anonymous>`, `<module>`, `Object.<anonymous>`) are skipped because a
 * commit in this repository can never change them.
 */
export function parseFailureTrace(stack: string): StackFrame[] {
  if (typeof stack !== "string") {
    throw new TypeError("stack must be a string");
  }
  return parseStackFrames(rewriteFileUrls(stack));
}

// A frame path counts as the changed path when it equals it or sits below it
// on a path-segment boundary, so `/ci/repo/src/parsers.ts` matches
// `src/parsers.ts` while `rc/parsers.ts` and `src/parsers.tsx` do not.
function pathEndsWith(path: string, suffix: string): boolean {
  return path === suffix || path.endsWith(`/${suffix}`);
}

function relatePath(framePath: string, changedPath: string): PathRelation {
  if (pathEndsWith(framePath, changedPath)) return "exact";
  const changedDir = dirname(changedPath);
  if (changedDir !== "" && pathEndsWith(dirname(framePath), changedDir)) return "same_directory";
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

function matchEntry(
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

  return { pathScore: PATH_RELATION_SCORES[best], files: [...files], symbols: [...symbols] };
}

function validateCommits(commits: readonly SuspectCommit[]): void {
  if (!Array.isArray(commits)) {
    throw new TypeError("commits must be an array of suspect commits");
  }
  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index] as SuspectCommit | null | undefined;
    if (commit === null || typeof commit !== "object") {
      throw new TypeError(`commit at index ${index} must be an object`);
    }
    if (typeof commit.sha !== "string" || commit.sha.trim() === "") {
      throw new TypeError(`commit at index ${index} must have a non-empty sha`);
    }
    if (!Array.isArray(commit.files)) {
      throw new TypeError(`commit ${commit.sha} must have a files array`);
    }
    if (commit.symbols !== undefined && !Array.isArray(commit.symbols)) {
      throw new TypeError(`commit ${commit.sha} must have a symbols array when provided`);
    }
  }
}

function validateTrace(trace: BisectTrace): void {
  if (trace === null || typeof trace !== "object" || !Array.isArray(trace.entries)) {
    throw new TypeError("trace must be an object with an entries array");
  }
  for (let index = 0; index < trace.entries.length; index += 1) {
    const entry = trace.entries[index] as BisectTraceEntry | null | undefined;
    if (entry === null || typeof entry !== "object") {
      throw new TypeError(`trace entry at index ${index} must be an object`);
    }
    if (typeof entry.testId !== "string") {
      throw new TypeError(`trace entry at index ${index} must have a string testId`);
    }
    if (typeof entry.stack !== "string") {
      throw new TypeError(`trace entry at index ${index} must have a string stack`);
    }
  }
}

function resolveWeights(options: RankAutoBisectOptions): { pathWeight: number; symbolWeight: number } {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object when provided");
  }
  const pathWeight = options.pathWeight ?? PATH_WEIGHT;
  const symbolWeight = options.symbolWeight ?? SYMBOL_WEIGHT;
  if (typeof pathWeight !== "number" || !Number.isFinite(pathWeight) || pathWeight < 0) {
    throw new RangeError(`pathWeight must be a finite number >= 0, got ${String(pathWeight)}`);
  }
  if (typeof symbolWeight !== "number" || !Number.isFinite(symbolWeight) || symbolWeight < 0) {
    throw new RangeError(`symbolWeight must be a finite number >= 0, got ${String(symbolWeight)}`);
  }
  return { pathWeight, symbolWeight };
}

function rankCommit(
  commit: SuspectCommit,
  traces: ReadonlyArray<{ testId: string; frames: readonly StackFrame[] }>,
  pathWeight: number,
  symbolWeight: number,
): RankedBisectSuspect {
  const changedPaths = [
    ...new Set(
      commit.files
        .filter((file): file is string => typeof file === "string")
        .map(normalizePath)
        .filter((path) => path !== ""),
    ),
  ];
  const changedSymbols = new Set(
    (commit.symbols ?? [])
      .filter((symbol): symbol is string => typeof symbol === "string")
      .map((symbol) => symbol.trim())
      .filter((symbol) => symbol !== ""),
  );

  let pathTotal = 0;
  let symbolTotal = 0;
  const matchedFiles = new Set<string>();
  const matchedSymbols = new Set<string>();
  const matchedTests = new Set<string>();

  for (const trace of traces) {
    const match = matchEntry(trace.frames, changedPaths, changedSymbols);
    pathTotal += match.pathScore;
    if (match.symbols.length > 0) symbolTotal += 1;
    for (const file of match.files) matchedFiles.add(file);
    for (const symbol of match.symbols) matchedSymbols.add(symbol);
    if (match.pathScore > 0 || match.symbols.length > 0) matchedTests.add(trace.testId);
  }

  const pathScore = traces.length === 0 ? 0 : pathTotal / traces.length;
  const symbolScore = traces.length === 0 ? 0 : symbolTotal / traces.length;

  const ranked: RankedBisectSuspect = {
    sha: commit.sha,
    score: round(pathWeight * pathScore + symbolWeight * symbolScore),
    pathScore: round(pathScore),
    symbolScore: round(symbolScore),
    matchedFiles: [...matchedFiles].sort(compareStrings),
    matchedSymbols: [...matchedSymbols].sort(compareStrings),
    matchedTests: [...matchedTests].sort(compareStrings),
  };
  if (commit.message !== undefined) ranked.message = commit.message;
  return ranked;
}

/**
 * Ranks bisect candidate commits by how closely they touch the files and
 * symbols named by a failing trace.
 *
 * Each commit earns a touched-path score (exact file = 1, same directory =
 * 0.25, unrelated = 0) and a changed-symbol score (1 when any changed symbol
 * appears in the trace, else 0), each averaged across the trace entries. The
 * results are ordered by `score` descending, then by `sha` ascending, so the
 * same inputs always yield the same order regardless of input arrangement.
 *
 * @param commits Candidate commits between the good and bad revisions.
 * @param trace   Failing trace entries supplying the test ids and stacks.
 * @param options Optional weight overrides; defaults sum to 1.
 * @returns One ranked entry per commit, most suspicious first.
 * @throws {TypeError} When commits, trace entries or options are malformed.
 * @throws {RangeError} When a weight override is negative or non-finite.
 */
export function rankAutoBisectSuspects(
  commits: readonly SuspectCommit[],
  trace: BisectTrace,
  options: RankAutoBisectOptions = {},
): RankedBisectSuspect[] {
  const { pathWeight, symbolWeight } = resolveWeights(options);
  validateCommits(commits);
  validateTrace(trace);

  const parsed = trace.entries.map((entry) => ({
    testId: entry.testId,
    frames: parseFailureTrace(entry.stack),
  }));

  return commits
    .map((commit) => rankCommit(commit, parsed, pathWeight, symbolWeight))
    .sort((a, b) => b.score - a.score || compareStrings(a.sha, b.sha));
}
