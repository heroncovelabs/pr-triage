// Self-contained CI log failure parser. No imports on purpose: this module is
// safe to load in any runtime without a dependency graph.

export interface ParsedFailure {
  runner: "vitest" | "jest" | "pytest" | "go" | "cargo";
  filePath: string | null;
  testName: string;
  message: string;
}

const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_OSC, "").replace(ANSI_CSI, "");
}

function normalizeLog(logText: string): string {
  return stripAnsi(logText).replace(/\r\n?/g, "\n");
}

function stripSurroundingQuotes(value: string): string {
  const first = value.charAt(0);
  const last = value.charAt(value.length - 1);
  if (value.length >= 2 && (first === '"' || first === "'" || first === "`") && last === first) {
    return value.slice(1, -1);
  }
  return value;
}

function normalizePath(rawPath: string): string {
  const unquoted = stripSurroundingQuotes(rawPath.trim()).replace(/\\/g, "/");
  const isAbsolute = unquoted.startsWith("/");
  const segments: string[] = [];
  for (const segment of unquoted.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!isAbsolute) {
        segments.push("..");
      }
      // ".." above the root of an absolute path is dropped.
      continue;
    }
    segments.push(segment);
  }
  const joined = segments.join("/");
  if (isAbsolute) return "/" + joined;
  return joined;
}

interface RawEntry {
  lineIndex: number;
  runner: ParsedFailure["runner"];
  filePath: string | null;
  testName: string;
  message: string;
}

function firstIndent(line: string): number {
  return line.length - line.trimStart().length;
}

function findNextNonBlank(lines: string[], from: number): number {
  for (let i = from; i < lines.length; i++) {
    if (lines[i].trim() !== "") return i;
  }
  return -1;
}

// Collects leading non-blank lines up to a blank line or a stop marker.
function collectMessage(
  lines: string[],
  start: number,
  isStop: (trimmed: string) => boolean,
): string {
  const parts: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") break;
    if (isStop(trimmed)) break;
    parts.push(trimmed);
  }
  return parts.join("\n");
}

const GO_SUBTEST_MARKER = /^--- (FAIL|PASS|SKIP):/;

// Collects go detail lines below the source line: only lines at bodyIndent, stopping at a
// blank line once details exist, at a line dedented to baseIndent, or at a nested marker.
function collectGoDetails(
  lines: string[],
  start: number,
  baseIndent: number,
  bodyIndent: number,
): string[] {
  const details: string[] = [];
  for (let j = start; j < lines.length; j++) {
    const line = lines[j];
    const trimmed = line.trim();
    if (trimmed === "") {
      if (details.length > 0) break;
      continue;
    }
    if (firstIndent(line) <= baseIndent) break;
    if (GO_SUBTEST_MARKER.test(trimmed)) break;
    if (firstIndent(line) === bodyIndent) details.push(trimmed);
  }
  return details;
}

// Returns the index of the first non-blank line at or after `start`, skipping blank lines.
function skipBlanks(lines: string[], start: number): number {
  let i = start;
  while (i < lines.length && lines[i].trim() === "") i++;
  return i;
}

const VITEST_FAIL = /^\s*FAIL\s+(.+?)\s*$/;
const JEST_MARKER = /^\s*FAIL\s+(.+?)\s*$/;
const JEST_TEST = /^\s*●\s*(.+?)\s*$/;
const PYTEST_SUMMARY = /^FAILED\s+(.+?)(?:\s+-\s+(.*))?$/;
const PYTEST_HEADER = /^_{2,}\s*(.+?)\s*_{2,}\s*$/;
const PYTEST_FILE = /^([^\s:]+\.py):\d+(?::\d+)?:\s*(.*)$/;
const PYTEST_ERROR_LINE = /^E\s{1,3}(.*)$/;
const GO_FAIL = /^\s*--- FAIL:\s+(.+?)\s+\([^)]*\)\s*$/;
const GO_SOURCE = /^\s*([^\s:]+\.go):(\d+)(?::\d+)?:\s*(.*)$/;
const CARGO_HEADER = /^-{2,}\s+(.+?)\s+stdout\s+-{2,}\s*$/;
const CARGO_PANIC = /^\s*thread\s+'[^']*'\s+panicked at\s+(.+?):(\d+):(\d+):\s*(.*)$/;

function isVitestStop(trimmed: string): boolean {
  return (
    trimmed.startsWith("❯") ||
    trimmed.startsWith("at ") ||
    trimmed.startsWith("⎯") ||
    trimmed.startsWith("FAIL") ||
    trimmed.startsWith("PASS")
  );
}

function parseVitest(lines: string[]): RawEntry[] {
  const entries: RawEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = VITEST_FAIL.exec(lines[i]);
    if (!match) continue;
    const remainder = match[1].trim();
    const separator = remainder.indexOf(" > ");
    // Bare `FAIL <path>` lines belong to jest and go reports, not vitest.
    if (separator === -1) continue;
    const filePath = normalizePath(remainder.slice(0, separator));
    const rest = remainder.slice(separator + " > ".length).trim();
    const testName = rest === "" ? filePath : rest;
    entries.push({
      lineIndex: i,
      runner: "vitest",
      filePath,
      testName,
      message: collectMessage(lines, skipBlanks(lines, i + 1), isVitestStop),
    });
  }
  return entries;
}

function isJestStop(trimmed: string): boolean {
  return (
    trimmed.startsWith("at ") ||
    trimmed.startsWith("●") ||
    trimmed.startsWith("FAIL") ||
    trimmed.startsWith("PASS")
  );
}

function parseJest(lines: string[]): RawEntry[] {
  const entries: RawEntry[] = [];
  let currentFile: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const marker = JEST_MARKER.exec(lines[i]);
    if (marker) {
      const remainder = marker[1].trim();
      if (remainder.includes(" > ")) {
        // Vitest-style marker in a mixed log: drop the jest attribution.
        currentFile = null;
      } else {
        currentFile = normalizePath(remainder);
        continue;
      }
    }
    if (/^\s*PASS\b/.test(lines[i])) {
      currentFile = null;
      continue;
    }
    const test = JEST_TEST.exec(lines[i]);
    if (!test) continue;
    const testName = test[1].trim();
    if (testName.startsWith("Test suite failed to run")) continue;
    entries.push({
      lineIndex: i,
      runner: "jest",
      filePath: currentFile,
      testName,
      message: collectMessage(lines, skipBlanks(lines, i + 1), isJestStop),
    });
  }
  return entries;
}

function parsePytest(lines: string[]): RawEntry[] {
  const entries: RawEntry[] = [];
  let hasSummary = false;

  for (let i = 0; i < lines.length; i++) {
    const match = PYTEST_SUMMARY.exec(lines[i]);
    if (!match) continue;
    hasSummary = true;
    const testId = match[1].trim();
    const message = match[2] === undefined ? "" : match[2].trim();
    const separator = testId.indexOf("::");
    let filePath: string | null;
    let testName: string;
    if (separator === -1) {
      filePath = null;
      testName = testId;
    } else {
      filePath = normalizePath(testId.slice(0, separator));
      const rest = testId.slice(separator + 2).trim();
      testName = rest === "" ? testId : rest;
    }
    entries.push({ lineIndex: i, runner: "pytest", filePath, testName, message });
  }

  if (hasSummary) return entries;

  for (let i = 0; i < lines.length; i++) {
    const header = PYTEST_HEADER.exec(lines[i]);
    if (!header) continue;
    const testName = header[1].trim();
    let filePath: string | null = null;
    let fallbackMessage = "";
    const errorLines: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].startsWith("===")) break;
      if (PYTEST_HEADER.test(lines[j])) break;
      const errorLine = PYTEST_ERROR_LINE.exec(lines[j]);
      if (errorLine) errorLines.push(errorLine[1].trim());
      if (filePath === null) {
        const fileMatch = PYTEST_FILE.exec(lines[j]);
        if (fileMatch) {
          filePath = normalizePath(fileMatch[1]);
          fallbackMessage = fileMatch[2].trim();
        }
      }
    }
    const message = errorLines.length > 0 ? errorLines.join("\n") : fallbackMessage;
    entries.push({ lineIndex: i, runner: "pytest", filePath, testName, message });
  }
  return entries;
}

function parseGo(lines: string[]): RawEntry[] {
  const entries: RawEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = GO_FAIL.exec(lines[i]);
    if (!match) continue;
    const testName = match[1].trim();
    const baseIndent = firstIndent(lines[i]);
    let filePath: string | null = null;
    let message = "";

    const firstBody = findNextNonBlank(lines, i + 1);
    if (firstBody !== -1 && firstIndent(lines[firstBody]) > baseIndent) {
      const bodyIndent = firstIndent(lines[firstBody]);
      let firstNonEmpty: string | null = null;
      let sourceMatched = false;
      for (let j = firstBody; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === "") break;
        const indent = firstIndent(line);
        if (indent <= baseIndent) break;
        if (indent !== bodyIndent) continue;
        // Nested `--- FAIL: Test/sub` lines are reported as their own entries.
        if (GO_SUBTEST_MARKER.test(line.trim())) continue;
        if (firstNonEmpty === null) firstNonEmpty = line.trim();
        const source = GO_SOURCE.exec(line);
        if (!source) continue;
        filePath = normalizePath(source[1]);
        message = source[3].trim();
        sourceMatched = true;
        break;
      }
      if (message === "") {
        const details = collectGoDetails(lines, firstBody, baseIndent, bodyIndent);
        if (details.length > 0) message = details.join("\n");
        else if (!sourceMatched && firstNonEmpty !== null) message = firstNonEmpty;
      }
    }

    entries.push({ lineIndex: i, runner: "go", filePath, testName, message });
  }
  return entries;
}

function isCargoStop(trimmed: string): boolean {
  return (
    trimmed.startsWith("note:") ||
    trimmed.startsWith("stack backtrace:") ||
    trimmed.startsWith("failures:") ||
    trimmed.startsWith("test result:")
  );
}

function parseCargo(lines: string[]): RawEntry[] {
  const entries: RawEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = CARGO_HEADER.exec(lines[i]);
    if (!header) continue;
    const testName = header[1].trim();
    let filePath: string | null = null;
    let message = "";

    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (CARGO_HEADER.test(line)) break;
      if (line.startsWith("failures:") || line.startsWith("test result:")) break;
      const panic = CARGO_PANIC.exec(line);
      if (!panic) continue;
      filePath = normalizePath(panic[1]);
      const inline = panic[4].trim();
      if (inline !== "") {
        message = inline;
      } else {
        message = collectMessage(lines, j + 1, isCargoStop);
      }
      break;
    }

    entries.push({ lineIndex: i, runner: "cargo", filePath, testName, message });
  }
  return entries;
}

export function parseCiLog(logText: string): ParsedFailure[] {
  if (logText.trim() === "") return [];
  const lines = normalizeLog(logText).split("\n");

  const all: RawEntry[] = [
    ...parseVitest(lines),
    ...parseJest(lines),
    ...parsePytest(lines),
    ...parseGo(lines),
    ...parseCargo(lines),
  ];

  // Array.prototype.sort is stable, so equal indices keep runner-parse order.
  all.sort((a, b) => a.lineIndex - b.lineIndex);

  const seen = new Set<string>();
  const result: ParsedFailure[] = [];
  for (const entry of all) {
    const key = entry.runner + "\u0000" + (entry.filePath ?? "") + "\u0000" + entry.testName;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      runner: entry.runner,
      filePath: entry.filePath,
      testName: entry.testName,
      message: entry.message,
    });
  }
  return result;
}
