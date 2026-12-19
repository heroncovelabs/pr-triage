// Deterministic fingerprinting and clustering of noisy CI failures.
//
// Stack traces and CI error lines carry run-specific noise (timestamps, memory
// addresses, temp directories, shifting line numbers) that hides the fact that
// two jobs failed for the same reason. This module rewrites that noise into
// stable placeholders, hashes the result with SHA-256 and groups failures that
// share a fingerprint. It has zero third-party dependencies and the same input
// always produces the same output.

import { createHash } from "node:crypto";

export interface ErrorFingerprint {
  // Hex-encoded SHA-256 of `normalized`.
  fingerprint: string;
  normalized: string;
}

export interface JobFailure {
  jobId: string;
  text: string;
}

export interface FailureCluster {
  fingerprint: string;
  normalized: string;
  // Text of the first occurrence, kept verbatim for display.
  sample: string;
  // Unique job ids, sorted by code units.
  jobIds: string[];
  occurrences: number;
}

type Rewrite = readonly [RegExp, string];

// Rules run in order on text whose backslashes are already forward slashes.
const NOISE_PATTERNS: readonly Rewrite[] = [
  // ISO 8601 / log-style timestamps, e.g. "2024-05-01T12:00:00.123Z".
  [
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
    "<timestamp>",
  ],
  // Bare wall-clock times, e.g. "[12:00:00.123]".
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, "<timestamp>"],
  [/\b0x[0-9a-f]+\b/gi, "0x<addr>"],
  // Per-run temp directories; the random segment is dropped, the rest is kept.
  [/(?:\/private)?\/var\/folders\/[^/\s]+\/[^/\s]+\/T\/[^/\s:'"()]+/g, "<tmp>"],
  [/\b[A-Za-z]:\/Users\/[^/\s]+\/AppData\/Local\/Temp\/[^/\s:'"()]+/gi, "<tmp>"],
  [/(?<![\w.])\/tmp\/[^/\s:'"()]+/g, "<tmp>"],
  // Line/column suffixes after a file extension, e.g. "foo.ts:12:5".
  [/(\.[A-Za-z0-9]+):\d+(?::\d+)?\b/g, "$1:<line>"],
  // Python-style "line 42".
  [/\bline \d+\b/g, "line <line>"],
];

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizeErrorText(text: string): string {
  const cleaned = text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "/");
  return NOISE_PATTERNS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    cleaned,
  )
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export function fingerprintError(text: string): ErrorFingerprint {
  const normalized = normalizeErrorText(text);
  const fingerprint = createHash("sha256").update(normalized).digest("hex");
  return { fingerprint, normalized };
}

// Groups failures by fingerprint. Clusters are ordered by occurrences
// (descending), then by fingerprint so ties are broken deterministically.
export function clusterFailures(failures: readonly JobFailure[]): FailureCluster[] {
  const clusters = new Map<string, FailureCluster>();

  for (const failure of failures) {
    const { fingerprint, normalized } = fingerprintError(failure.text);
    let cluster = clusters.get(fingerprint);
    if (cluster === undefined) {
      cluster = { fingerprint, normalized, sample: failure.text, jobIds: [], occurrences: 0 };
      clusters.set(fingerprint, cluster);
    }
    cluster.occurrences += 1;
    if (!cluster.jobIds.includes(failure.jobId)) {
      cluster.jobIds.push(failure.jobId);
    }
  }

  return [...clusters.values()]
    .map((cluster) => ({ ...cluster, jobIds: [...cluster.jobIds].sort(compareCodeUnits) }))
    .sort(
      (a, b) =>
        b.occurrences - a.occurrences || compareCodeUnits(a.fingerprint, b.fingerprint),
    );
}
