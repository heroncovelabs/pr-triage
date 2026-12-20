// Root-cause clustering of CI failures into lint, type, unit and env buckets.
//
// Each failing job contributes one log line. The line is matched against a
// fixed, ordered set of rules and the failure is assigned to the first cause
// whose patterns match; lines no rule recognises fall back to "unknown". The
// module has zero third-party dependencies and is fully deterministic.

export type RootCause = "lint" | "type" | "unit" | "env" | "unknown";

export interface CiFailure {
  job: string;
  logLine: string;
}

export interface ClusterSummary {
  cause: RootCause;
  // Number of failures assigned to this cause, duplicates included.
  count: number;
  // Unique job names, sorted by code units.
  jobs: string[];
}

type CauseRule = readonly [Exclude<RootCause, "unknown">, readonly RegExp[]];

// Rules are tried in order; the first cause with a matching pattern wins.
const CAUSE_RULES: readonly CauseRule[] = [
  [
    "lint",
    [
      /\b(?:eslint|tslint|stylelint|prettier|lint)\b/i,
      // ESLint stylish output, e.g. "3:7  error  'x' is unused  no-unused-vars".
      /^\s*\d+:\d+\s+(?:error|warning)\s+.+\s(?:@[\w-]+\/)?(?:[\w-]+\/)?[a-z]+(?:-[a-z]+)+\s*$/,
    ],
  ],
  ["type", [/\bTS\d{4,5}\b/]],
  [
    "unit",
    [
      /\bassert(?:ion)?(?:error)?\b/i,
      /\btests?[ -]failed\b/i,
      /\bexpected\b.+\bto\b/i,
      /^\s*FAIL\b/,
    ],
  ],
  [
    "env",
    [
      /\btim(?:ed|e)[ -]?out\b/i,
      /\b(?:ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN)\b/,
      /\bnetwork\b/i,
      /\bsocket hang up\b/i,
    ],
  ],
];

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function classifyFailure(logLine: string): RootCause {
  for (const [cause, patterns] of CAUSE_RULES) {
    if (patterns.some((pattern) => pattern.test(logLine))) return cause;
  }
  return "unknown";
}

// Groups failures by root cause. Clusters are ordered by count (descending),
// then by cause name so ties are broken deterministically.
export function clusterFailures(failures: readonly CiFailure[]): ClusterSummary[] {
  if (!Array.isArray(failures)) {
    throw new TypeError("failures must be an array");
  }

  const clusters = new Map<RootCause, { count: number; jobs: Set<string> }>();

  failures.forEach((failure, index) => {
    if (typeof failure?.job !== "string" || typeof failure.logLine !== "string") {
      throw new TypeError(`failure at index ${index} must have string job and logLine`);
    }
    const cause = classifyFailure(failure.logLine);
    let cluster = clusters.get(cause);
    if (cluster === undefined) {
      cluster = { count: 0, jobs: new Set() };
      clusters.set(cause, cluster);
    }
    cluster.count += 1;
    cluster.jobs.add(failure.job);
  });

  return [...clusters.entries()]
    .map(([cause, { count, jobs }]) => ({
      cause,
      count,
      jobs: [...jobs].sort(compareCodeUnits),
    }))
    .sort((a, b) => b.count - a.count || compareCodeUnits(a.cause, b.cause));
}
