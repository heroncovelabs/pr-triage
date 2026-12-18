// Deterministic extraction of error windows from large CI logs.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and treats the supplied log text as read-only. The same input
// always produces the same output.

export interface LogChunkOptions {
  /** Lines of context kept before each error line. Defaults to 5. */
  contextBefore?: number;
  /** Lines of context kept after each error line. Defaults to 10. */
  contextAfter?: number;
  /** UTF-8 byte budget shared by the text of all windows. Defaults to 32768. */
  maxBytes?: number;
}

export interface LogWindow {
  /** 1-based number of the first line in the window. */
  startLine: number;
  /** 1-based number of the last line in the window (inclusive). */
  endLine: number;
  /** 1-based numbers of the error lines inside the window, ascending. */
  triggerLines: number[];
  /** The window's lines joined with "\n". */
  text: string;
  /** True when the byte budget cut this window short. */
  truncated: boolean;
}

// Lines that start or belong to a failure: error headers, test failure
// markers, and stack frames from JS/Java (`at ...`) and Python (`File ...`).
const TRIGGER_PATTERNS: readonly RegExp[] = [
  /\b\w*(?:Error|Exception)\b/,
  /\berror(?:\[\w+\]| TS\d+)?:/i,
  /^\s*(?:FAIL|FAILED)\b/,
  /\bpanicked at\b/,
  /^Traceback \(most recent call last\):/,
  /^\s+at\s+\S/,
  /^\s+File ".+", line \d+/,
];

interface LineRange {
  start: number;
  end: number;
  triggers: number[];
}

function assertNonNegativeInteger(label: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`);
  }
}

function isTrigger(line: string): boolean {
  return TRIGGER_PATTERNS.some((pattern) => pattern.test(line));
}

function splitLines(logText: string): string[] {
  if (logText === "") return [];
  const lines = logText.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function utf8Length(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

function byteLength(text: string): number {
  let bytes = 0;
  for (const char of text) bytes += utf8Length(char.codePointAt(0)!);
  return bytes;
}

/** Longest prefix of `text` that fits in `maxBytes`, never splitting a code point. */
function truncateToBytes(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += utf8Length(char.codePointAt(0)!);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** Expands each trigger line by its context and merges overlapping or adjacent ranges. */
function mergeRanges(
  triggers: readonly number[],
  lineCount: number,
  contextBefore: number,
  contextAfter: number,
): LineRange[] {
  const ranges: LineRange[] = [];
  for (const trigger of triggers) {
    const start = Math.max(0, trigger - contextBefore);
    const end = Math.min(lineCount - 1, trigger + contextAfter);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
      last.triggers.push(trigger);
    } else {
      ranges.push({ start, end, triggers: [trigger] });
    }
  }
  return ranges;
}

export function extractErrorWindows(
  logText: string,
  options: LogChunkOptions = {},
): LogWindow[] {
  const { contextBefore = 5, contextAfter = 10, maxBytes = 32768 } = options;
  assertNonNegativeInteger("contextBefore", contextBefore);
  assertNonNegativeInteger("contextAfter", contextAfter);
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("maxBytes must be a positive integer");
  }

  const lines = splitLines(logText);
  const triggers: number[] = [];
  lines.forEach((line, index) => {
    if (isTrigger(line)) triggers.push(index);
  });

  const windows: LogWindow[] = [];
  let remaining = maxBytes;
  for (const range of mergeRanges(triggers, lines.length, contextBefore, contextAfter)) {
    const kept: string[] = [];
    let truncated = false;
    for (let index = range.start; index <= range.end; index++) {
      const separator = kept.length > 0 ? 1 : 0;
      const cost = separator + byteLength(lines[index]);
      if (cost <= remaining) {
        kept.push(lines[index]);
        remaining -= cost;
        continue;
      }
      truncated = true;
      const partial = truncateToBytes(lines[index], remaining - separator);
      if (partial !== "") {
        kept.push(partial);
        remaining = 0;
      }
      break;
    }
    if (kept.length === 0) break;

    const endLine = range.start + kept.length;
    windows.push({
      startLine: range.start + 1,
      endLine,
      triggerLines: range.triggers
        .filter((trigger) => trigger < endLine)
        .map((trigger) => trigger + 1),
      text: kept.join("\n"),
      truncated,
    });
    if (truncated) break;
  }
  return windows;
}
