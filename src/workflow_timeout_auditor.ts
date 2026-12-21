// Deterministic timeout audit for CI workflow jobs.
//
// Flags jobs whose `timeout-minutes` is missing, invalid, or above the allowed
// ceiling (60 minutes by default), and recommends a per-job timeout cap derived
// from the job's historical P95 runtime plus headroom. Zero runtime
// dependencies; inputs are treated as read-only and the same input always
// produces the same output.

export type TimeoutIssue = "MISSING_TIMEOUT" | "INVALID_TIMEOUT" | "EXCESSIVE_TIMEOUT";

export interface WorkflowJobConfig {
  /** Job identifier, unique within the audited workflows. */
  id: string;
  /** Configured `timeout-minutes`; undefined or null when not set. */
  timeoutMinutes?: number | null;
}

export interface JobRuntimeSample {
  jobId: string;
  /** Observed wall-clock runtime of one run, in minutes. */
  durationMinutes: number;
}

export interface TimeoutAuditOptions {
  /** Highest acceptable timeout in minutes. Default 60. */
  maxTimeoutMinutes?: number;
  /** Lowest timeout ever recommended, in minutes. Default 5. */
  minTimeoutMinutes?: number;
  /** Multiplier applied to the P95 runtime to leave headroom. Default 1.5. */
  headroomFactor?: number;
}

export interface JobTimeoutAudit {
  jobId: string;
  configuredMinutes: number | null;
  issues: TimeoutIssue[];
  sampleCount: number;
  /** Nearest-rank P95 of historical runtimes; null without history. */
  p95Minutes: number | null;
  /** Recommended timeout cap in whole minutes; null without history. */
  recommendedMinutes: number | null;
}

export interface TimeoutAuditReport {
  /** One entry per job, sorted by job id. */
  jobs: JobTimeoutAudit[];
  /** Number of jobs with at least one issue. */
  flaggedCount: number;
}

const DEFAULT_MAX_TIMEOUT_MINUTES = 60;
const DEFAULT_MIN_TIMEOUT_MINUTES = 5;
const DEFAULT_HEADROOM_FACTOR = 1.5;

function requirePositive(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${value}`);
  }
  return value;
}

/** Nearest-rank percentile of a non-empty list of values. */
function nearestRankPercentile(values: readonly number[], percentile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)];
}

function groupDurations(samples: readonly JobRuntimeSample[]): Map<string, number[]> {
  const byJob = new Map<string, number[]>();
  for (const sample of samples) {
    const duration = sample.durationMinutes;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new RangeError(
        `durationMinutes for job "${sample.jobId}" must be a non-negative finite number, got ${duration}`,
      );
    }
    const durations = byJob.get(sample.jobId) ?? [];
    durations.push(duration);
    byJob.set(sample.jobId, durations);
  }
  return byJob;
}

function classifyTimeout(configured: number | null, maxMinutes: number): TimeoutIssue[] {
  if (configured === null) return ["MISSING_TIMEOUT"];
  if (!Number.isFinite(configured) || configured <= 0) return ["INVALID_TIMEOUT"];
  if (configured > maxMinutes) return ["EXCESSIVE_TIMEOUT"];
  return [];
}

/**
 * Audit CI job timeouts and recommend per-job caps from historical runtimes.
 *
 * The recommendation is `ceil(P95 * headroomFactor)`, clamped to
 * `[minTimeoutMinutes, maxTimeoutMinutes]`. Runtime samples for jobs not in
 * `jobs` are ignored.
 */
export function auditWorkflowTimeouts(
  jobs: readonly WorkflowJobConfig[],
  history: readonly JobRuntimeSample[] = [],
  options: TimeoutAuditOptions = {},
): TimeoutAuditReport {
  const maxMinutes = requirePositive(
    "maxTimeoutMinutes",
    options.maxTimeoutMinutes ?? DEFAULT_MAX_TIMEOUT_MINUTES,
  );
  const minMinutes = requirePositive(
    "minTimeoutMinutes",
    options.minTimeoutMinutes ?? DEFAULT_MIN_TIMEOUT_MINUTES,
  );
  if (minMinutes > maxMinutes) {
    throw new RangeError(
      `minTimeoutMinutes (${minMinutes}) must not exceed maxTimeoutMinutes (${maxMinutes})`,
    );
  }
  const headroom = requirePositive("headroomFactor", options.headroomFactor ?? DEFAULT_HEADROOM_FACTOR);

  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.id)) throw new Error(`duplicate job id "${job.id}"`);
    seen.add(job.id);
  }
  const durationsByJob = groupDurations(history);

  const audits = jobs.map((job): JobTimeoutAudit => {
    const configuredMinutes = job.timeoutMinutes ?? null;
    const durations = durationsByJob.get(job.id) ?? [];
    const p95Minutes = durations.length > 0 ? nearestRankPercentile(durations, 95) : null;
    const recommendedMinutes =
      p95Minutes === null
        ? null
        : Math.min(maxMinutes, Math.max(minMinutes, Math.ceil(p95Minutes * headroom)));
    return {
      jobId: job.id,
      configuredMinutes,
      issues: classifyTimeout(configuredMinutes, maxMinutes),
      sampleCount: durations.length,
      p95Minutes,
      recommendedMinutes,
    };
  });
  audits.sort((a, b) => (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));

  return {
    jobs: audits,
    flaggedCount: audits.filter((audit) => audit.issues.length > 0).length,
  };
}
