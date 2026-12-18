// Deterministic deduplication of CI failures across matrix jobs.
//
// The same test often fails identically on every leg of a CI matrix (e.g.
// Python 3.10/3.11/3.12 or ubuntu/macos/windows). This module collapses such
// failures into one entry while keeping the affected job names and the number
// of occurrences. It has zero third-party dependencies and the same input
// always produces the same output.

import { createHash } from "node:crypto";

export interface MatrixFailure {
  jobName: string;
  file?: string | null;
  line?: number | null;
  testName?: string | null;
  message: string;
}

export interface DeduplicatedFailure {
  fingerprint: string;
  file: string | null;
  line: number | null;
  testName: string | null;
  // Message of the first occurrence, kept verbatim for display.
  message: string;
  // Unique job names, sorted by code units.
  jobNames: string[];
  occurrences: number;
}

type Rewrite = readonly [RegExp, string];

// GitHub Actions workspace roots on Linux, macOS and Windows runners. Paths are
// matched after backslashes have been converted to forward slashes.
const WORKSPACE_PATTERNS: readonly Rewrite[] = [
  [/(?:[A-Za-z]:)?\/(?:home|Users)\/runner\/work\/[^/\s]+\/[^/\s]+\//g, ""],
  [/\b[A-Za-z]:\/a\/[^/\s]+\/[^/\s]+\//g, ""],
];

// Each rule rewrites text that legitimately varies between matrix legs into a
// stable placeholder, so otherwise identical failures share a fingerprint.
const VOLATILE_PATTERNS: readonly Rewrite[] = [
  ...WORKSPACE_PATTERNS,
  // Interpreter-specific install prefixes, e.g. ".../lib/python3.11/site-packages/".
  [/[^\s"'()]*\/site-packages\//g, "<site-packages>/"],
  [/\bpython\d+(?:\.\d+)*\b/gi, "python<ver>"],
  // Memory addresses and timings differ from run to run.
  [/\b0x[0-9a-f]+\b/gi, "0x<addr>"],
  [/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g, "<duration>"],
];

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function applyRewrites(text: string, rewrites: readonly Rewrite[]): string {
  return rewrites.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
}

function normalizePath(path: string): string {
  const slashed = path.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  return applyRewrites(slashed, WORKSPACE_PATTERNS).replace(/^(?:\.\/)+/, "");
}

function normalizeMessage(message: string): string {
  const cleaned = message
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "/");
  return applyRewrites(cleaned, VOLATILE_PATTERNS)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export function fingerprintFailure(failure: MatrixFailure): string {
  const key = JSON.stringify([
    failure.file ? normalizePath(failure.file) : null,
    failure.line ?? null,
    failure.testName?.trim() || null,
    normalizeMessage(failure.message),
  ]);
  return createHash("sha256").update(key).digest("hex");
}

export function deduplicateFailures(
  failures: readonly MatrixFailure[],
): DeduplicatedFailure[] {
  const groups = new Map<string, DeduplicatedFailure>();

  for (const failure of failures) {
    const fingerprint = fingerprintFailure(failure);
    let group = groups.get(fingerprint);
    if (group === undefined) {
      group = {
        fingerprint,
        file: failure.file ?? null,
        line: failure.line ?? null,
        testName: failure.testName ?? null,
        message: failure.message,
        jobNames: [],
        occurrences: 0,
      };
      groups.set(fingerprint, group);
    }
    group.occurrences += 1;
    if (!group.jobNames.includes(failure.jobName)) {
      group.jobNames.push(failure.jobName);
    }
  }

  // Groups keep first-occurrence order; job names are sorted for stability.
  return [...groups.values()].map((group) => ({
    ...group,
    jobNames: [...group.jobNames].sort(compareCodeUnits),
  }));
}
