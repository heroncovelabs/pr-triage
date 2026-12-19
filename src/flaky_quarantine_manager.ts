// Deterministic flaky-test quarantine management.
//
// Decides, from historical run outcomes and the current quarantine list, which
// tests are quarantined (their failures do not block CI). A test is
// auto-quarantined once it fails often enough within a recent window of runs
// while still passing sometimes; it graduates after enough consecutive passes
// since it was quarantined; a quarantine expires once it is older than the
// stale window; and a quarantine only takes effect with a GitHub issue link to
// track the fix. Zero runtime dependencies; inputs are treated as read-only and
// the same input always produces the same output.

export type QuarantineOutcome = "pass" | "fail";

export interface QuarantineRun {
  runId: string;
  testId: string;
  outcome: QuarantineOutcome;
  /** Epoch milliseconds when the run finished. */
  timestamp: number;
}

export interface QuarantineRecord {
  testId: string;
  /** Epoch milliseconds when the test was quarantined. */
  since: number;
  /** GitHub issue tracking the flake, e.g. https://github.com/org/repo/issues/12. */
  issueUrl?: string;
}

export interface QuarantinePolicy {
  /** Failures within the recent window that trigger auto-quarantine. Default 3. */
  quarantineFailures?: number;
  /** Number of most recent runs considered for auto-quarantine. Default 20. */
  windowSize?: number;
  /** Consecutive passes since quarantine needed to graduate. Default 5. */
  graduationPasses?: number;
  /** Age in milliseconds after which a quarantine expires. Default 14 days. */
  staleAfterMs?: number;
  /** Only honour quarantines that carry a valid GitHub issue link. Default true. */
  requireIssueLink?: boolean;
}

export interface QuarantineInput {
  runs: readonly QuarantineRun[];
  records?: readonly QuarantineRecord[];
  /** Epoch milliseconds used as the evaluation time. */
  now: number;
  policy?: QuarantinePolicy;
}

export type QuarantineStatus = "healthy" | "quarantined" | "needs_issue" | "graduated" | "expired";

export interface QuarantineDecision {
  testId: string;
  status: QuarantineStatus;
  /** Whether failures of this test are currently suppressed. */
  quarantined: boolean;
  /** Quarantine start time; `now` for a newly auto-quarantined test. */
  since: number | null;
  issueUrl: string | null;
  /** Failures within the recent window. */
  recentFailures: number;
  /** Trailing consecutive passes (since quarantine, for quarantined tests). */
  consecutivePasses: number;
}

export interface QuarantineState {
  /** One decision per known test, sorted by testId. */
  decisions: QuarantineDecision[];
}

export interface QuarantineFilterResult {
  /** Failing tests that should still fail the build, sorted and deduplicated. */
  blocking: string[];
  /** Failing tests suppressed by an active quarantine, sorted and deduplicated. */
  suppressed: string[];
}

export const DEFAULT_QUARANTINE_FAILURES = 3;
export const DEFAULT_WINDOW_SIZE = 20;
export const DEFAULT_GRADUATION_PASSES = 5;
export const DEFAULT_STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9]\d*$/;

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

function requireFinite(name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got ${value}`);
  }
  return value;
}

function requireNonEmpty(name: string, value: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether `url` is a link to a GitHub issue. */
export function isGithubIssueUrl(url: string | undefined): url is string {
  return typeof url === "string" && GITHUB_ISSUE_URL.test(url);
}

function groupRunsByTest(runs: readonly QuarantineRun[]): Map<string, QuarantineRun[]> {
  const byTest = new Map<string, QuarantineRun[]>();
  for (const run of runs) {
    requireNonEmpty("runId", run.runId);
    requireNonEmpty("testId", run.testId);
    requireFinite(`timestamp of run "${run.runId}"`, run.timestamp);
    if (run.outcome !== "pass" && run.outcome !== "fail") {
      throw new TypeError(
        `Invalid outcome for test "${run.testId}": expected "pass" or "fail", got "${String(run.outcome)}"`,
      );
    }
    const list = byTest.get(run.testId) ?? [];
    list.push(run);
    byTest.set(run.testId, list);
  }
  for (const list of byTest.values()) {
    list.sort((a, b) => a.timestamp - b.timestamp || compareStrings(a.runId, b.runId));
  }
  return byTest;
}

function indexRecords(records: readonly QuarantineRecord[]): Map<string, QuarantineRecord> {
  const byTest = new Map<string, QuarantineRecord>();
  for (const record of records) {
    requireNonEmpty("testId", record.testId);
    requireFinite(`since of quarantined test "${record.testId}"`, record.since);
    if (byTest.has(record.testId)) {
      throw new Error(`Duplicate quarantine record for test "${record.testId}"`);
    }
    byTest.set(record.testId, record);
  }
  return byTest;
}

function trailingPasses(runs: readonly QuarantineRun[]): number {
  let count = 0;
  for (let i = runs.length - 1; i >= 0 && runs[i].outcome === "pass"; i -= 1) count += 1;
  return count;
}

/**
 * Evaluate the quarantine status of every test seen in the run history or the
 * existing quarantine records.
 *
 * Quarantined tests are checked for graduation first, then stale expiry, then
 * the issue link requirement. Other tests are auto-quarantined when the recent
 * window holds at least `quarantineFailures` failures and at least one pass
 * (tests that never pass are broken, not flaky).
 */
export function evaluateQuarantineState(input: QuarantineInput): QuarantineState {
  const now = requireFinite("now", input.now);
  const policy = input.policy ?? {};
  const quarantineFailures = requirePositiveInteger(
    "quarantineFailures",
    policy.quarantineFailures ?? DEFAULT_QUARANTINE_FAILURES,
  );
  const windowSize = requirePositiveInteger("windowSize", policy.windowSize ?? DEFAULT_WINDOW_SIZE);
  const graduationPasses = requirePositiveInteger(
    "graduationPasses",
    policy.graduationPasses ?? DEFAULT_GRADUATION_PASSES,
  );
  const staleAfterMs = policy.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  if (!Number.isFinite(staleAfterMs) || staleAfterMs <= 0) {
    throw new RangeError(`staleAfterMs must be a positive finite number, got ${staleAfterMs}`);
  }
  const requireIssueLink = policy.requireIssueLink ?? true;

  const runsByTest = groupRunsByTest(input.runs);
  const records = indexRecords(input.records ?? []);
  const testIds = [...new Set([...runsByTest.keys(), ...records.keys()])].sort(compareStrings);

  const decisions = testIds.map((testId): QuarantineDecision => {
    const runs = runsByTest.get(testId) ?? [];
    const recent = runs.slice(-windowSize);
    const recentFailures = recent.filter((run) => run.outcome === "fail").length;
    const record = records.get(testId);

    if (record === undefined) {
      const isFlaky = recentFailures >= quarantineFailures && recentFailures < recent.length;
      const decision: QuarantineDecision = {
        testId,
        status: "healthy",
        quarantined: false,
        since: null,
        issueUrl: null,
        recentFailures,
        consecutivePasses: trailingPasses(runs),
      };
      if (!isFlaky) return decision;
      // A new quarantine has no issue yet, so it waits for one when links are required.
      const status = requireIssueLink ? "needs_issue" : "quarantined";
      return { ...decision, status, quarantined: status === "quarantined", since: now };
    }

    const issueUrl = record.issueUrl ?? null;
    const consecutivePasses = trailingPasses(runs.filter((run) => run.timestamp >= record.since));
    const decide = (status: QuarantineStatus): QuarantineDecision => ({
      testId,
      status,
      quarantined: status === "quarantined",
      since: record.since,
      issueUrl,
      recentFailures,
      consecutivePasses,
    });

    if (consecutivePasses >= graduationPasses) return decide("graduated");
    if (now - record.since >= staleAfterMs) return decide("expired");
    if (requireIssueLink && !isGithubIssueUrl(record.issueUrl)) return decide("needs_issue");
    return decide("quarantined");
  });

  return { decisions };
}

/**
 * Split failing tests into those that still block the build and those
 * suppressed by an active quarantine.
 */
export function applyQuarantineFilter(
  failingTestIds: readonly string[],
  state: QuarantineState,
): QuarantineFilterResult {
  const active = new Set(
    state.decisions.filter((decision) => decision.quarantined).map((decision) => decision.testId),
  );
  const blocking: string[] = [];
  const suppressed: string[] = [];
  for (const testId of [...new Set(failingTestIds)].sort(compareStrings)) {
    (active.has(testId) ? suppressed : blocking).push(testId);
  }
  return { blocking, suppressed };
}
