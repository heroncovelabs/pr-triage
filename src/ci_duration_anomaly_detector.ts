// Deterministic CI job runtime regression detection.
//
// For each job, the latest duration is compared against its historical
// baseline using a robust modified z-score: (current - median) / (1.4826 * MAD),
// where MAD is the median absolute deviation. Median and MAD are insensitive to
// the occasional outlier run, so one slow cache-miss in history does not mask
// or fake a regression. To avoid flagging tiny fast jobs (e.g. 2s -> 4s), a
// regression additionally requires a minimum absolute and relative slowdown.
// Zero runtime dependencies; inputs are treated as read-only and the same input
// always produces the same output.

export interface CiJobDurations {
  /** Unique job identifier, e.g. "build / linux-x64". */
  job: string;
  /** Historical durations in seconds, any order. */
  history: readonly number[];
  /** Duration of the run under evaluation, in seconds. */
  current: number;
}

export interface CiDurationAnomalyOptions {
  /** Modified z-score at or above which a slowdown is significant. Default 3.5. */
  zThreshold?: number;
  /** Minimum history length needed to judge a job. Default 5. */
  minHistory?: number;
  /** Minimum slowdown in seconds over the median to flag a regression. Default 30. */
  minAbsoluteIncrease?: number;
  /** Minimum slowdown relative to the median (0.2 = 20%). Default 0.2. */
  minRelativeIncrease?: number;
  /**
   * Lower bound for the z-score denominator as a fraction of the median, so a
   * perfectly stable history (MAD = 0) does not turn jitter into huge z-scores.
   * Default 0.05.
   */
  minScaleRatio?: number;
  /** Absolute lower bound in seconds for the z-score denominator. Default 1. */
  minScale?: number;
}

export type CiDurationStatus =
  | "regression"
  | "ok"
  | "below_noise_floor"
  | "insufficient_history";

export interface CiDurationResult {
  job: string;
  status: CiDurationStatus;
  current: number;
  sampleCount: number;
  /** Baseline statistics; null when history is too short to judge. */
  median: number | null;
  mad: number | null;
  zScore: number | null;
  /** current - median, in seconds. */
  increase: number | null;
  /** increase / median; null when the median is zero or history is too short. */
  relativeIncrease: number | null;
}

export interface CiDurationAnomalyReport {
  /** Every job, sorted by job name. */
  jobs: CiDurationResult[];
  /** Regressions only, highest z-score first, ties broken by job name. */
  anomalies: CiDurationResult[];
}

/** Scales MAD to be a consistent estimator of the standard deviation for normal data. */
const MAD_SCALE = 1.4826;

const DEFAULTS: Required<CiDurationAnomalyOptions> = {
  zThreshold: 3.5,
  minHistory: 5,
  minAbsoluteIncrease: 30,
  minRelativeIncrease: 0.2,
  minScaleRatio: 0.05,
  minScale: 1,
};

function requireNonNegative(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number, got ${value}`);
  }
  return value;
}

function resolveOptions(options: CiDurationAnomalyOptions): Required<CiDurationAnomalyOptions> {
  const resolved = { ...DEFAULTS, ...options };
  if (!(resolved.zThreshold > 0) || !Number.isFinite(resolved.zThreshold)) {
    throw new RangeError(`zThreshold must be a finite positive number, got ${resolved.zThreshold}`);
  }
  if (!Number.isInteger(resolved.minHistory) || resolved.minHistory < 1) {
    throw new RangeError(`minHistory must be a positive integer, got ${resolved.minHistory}`);
  }
  requireNonNegative("minAbsoluteIncrease", resolved.minAbsoluteIncrease);
  requireNonNegative("minRelativeIncrease", resolved.minRelativeIncrease);
  requireNonNegative("minScaleRatio", resolved.minScaleRatio);
  if (!(resolved.minScale > 0) || !Number.isFinite(resolved.minScale)) {
    throw new RangeError(`minScale must be a finite positive number, got ${resolved.minScale}`);
  }
  return resolved;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function compareJobs(a: CiDurationResult, b: CiDurationResult): number {
  return a.job < b.job ? -1 : a.job > b.job ? 1 : 0;
}

function evaluateJob(
  input: CiJobDurations,
  options: Required<CiDurationAnomalyOptions>,
): CiDurationResult {
  const current = requireNonNegative(`${input.job}: current`, input.current);
  input.history.forEach((value, i) => requireNonNegative(`${input.job}: history[${i}]`, value));

  const sampleCount = input.history.length;
  if (sampleCount < options.minHistory) {
    return {
      job: input.job,
      status: "insufficient_history",
      current,
      sampleCount,
      median: null,
      mad: null,
      zScore: null,
      increase: null,
      relativeIncrease: null,
    };
  }

  const baseline = median(input.history);
  const mad = median(input.history.map((value) => Math.abs(value - baseline)));
  const scale = Math.max(MAD_SCALE * mad, options.minScaleRatio * baseline, options.minScale);
  const increase = current - baseline;
  const zScore = increase / scale;
  const relativeIncrease = baseline > 0 ? increase / baseline : null;

  let status: CiDurationStatus = "ok";
  if (zScore >= options.zThreshold) {
    const material =
      increase >= options.minAbsoluteIncrease &&
      (relativeIncrease === null || relativeIncrease >= options.minRelativeIncrease);
    status = material ? "regression" : "below_noise_floor";
  }

  return {
    job: input.job,
    status,
    current,
    sampleCount,
    median: baseline,
    mad,
    zScore,
    increase,
    relativeIncrease,
  };
}

/**
 * Detect statistically significant CI job runtime regressions.
 *
 * A job is a regression only when its current duration is significantly slower
 * than its history (modified z-score >= zThreshold) and the slowdown is
 * material in both absolute and relative terms. Speedups are never flagged.
 */
export function detectCiDurationAnomalies(
  jobs: readonly CiJobDurations[],
  options: CiDurationAnomalyOptions = {},
): CiDurationAnomalyReport {
  const resolved = resolveOptions(options);
  const seen = new Set<string>();
  for (const { job } of jobs) {
    if (seen.has(job)) throw new Error(`duplicate job: ${job}`);
    seen.add(job);
  }

  const results = jobs.map((job) => evaluateJob(job, resolved)).sort(compareJobs);
  const anomalies = results
    .filter((result) => result.status === "regression")
    .sort((a, b) => (b.zScore as number) - (a.zScore as number) || compareJobs(a, b));
  return { jobs: results, anomalies };
}
