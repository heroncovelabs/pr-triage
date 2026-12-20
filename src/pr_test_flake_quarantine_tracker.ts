// Deterministic per-pull-request test flake quarantine tracking.
//
// Counts repeated flake reports for each (pull request, test) pair and decides
// which tests to quarantine on a pull request once their report count reaches
// the configured threshold. Zero runtime dependencies; inputs are treated as
// read-only and the same input always produces the same output regardless of
// record order.

export interface PrFlakeReport {
  /** Pull request number the flake was observed on. */
  prNumber: number;
  /** Stable identifier of the flaky test, e.g. "tests/foo.test.ts > adds". */
  testId: string;
  /** Epoch milliseconds when the flake was reported. */
  reportedAt: number;
}

export interface PrFlakeQuarantineDecision {
  prNumber: number;
  testId: string;
  /** Number of flake reports for this test on this pull request. */
  reportCount: number;
  firstReportedAt: number;
  lastReportedAt: number;
  /** Whether the report count reached the threshold. */
  quarantined: boolean;
  /** Timestamp of the report that reached the threshold, or null if not reached. */
  quarantinedAt: number | null;
}

export interface PrFlakeQuarantineResult {
  threshold: number;
  /** One decision per (prNumber, testId), sorted by prNumber then testId. */
  decisions: PrFlakeQuarantineDecision[];
  /** Number of decisions with `quarantined: true`. */
  quarantinedCount: number;
}

export interface PrTestFlakeQuarantineTrackerInput {
  records: readonly PrFlakeReport[];
  threshold: number;
}

export interface PrTestFlakeQuarantineTrackerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: PrTestFlakeQuarantineTrackerInput): PrFlakeQuarantineResult;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateRecord(record: PrFlakeReport, index: number): void {
  if (!Number.isInteger(record.prNumber) || record.prNumber < 1) {
    throw new RangeError(`records[${index}].prNumber must be a positive integer, got ${record.prNumber}`);
  }
  if (typeof record.testId !== "string" || record.testId.length === 0) {
    throw new TypeError(`records[${index}].testId must be a non-empty string`);
  }
  if (!Number.isFinite(record.reportedAt)) {
    throw new RangeError(`records[${index}].reportedAt must be a finite number, got ${record.reportedAt}`);
  }
}

/**
 * Group flake reports by pull request and test, and quarantine every test whose
 * report count on a pull request reaches `threshold`.
 */
export function trackPrTestFlakeQuarantine(
  records: readonly PrFlakeReport[],
  threshold: number,
): PrFlakeQuarantineResult {
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new RangeError(`threshold must be a positive integer, got ${threshold}`);
  }

  const groups = new Map<number, Map<string, number[]>>();
  records.forEach((record, index) => {
    validateRecord(record, index);
    const byTest = groups.get(record.prNumber) ?? new Map<string, number[]>();
    const times = byTest.get(record.testId) ?? [];
    times.push(record.reportedAt);
    byTest.set(record.testId, times);
    groups.set(record.prNumber, byTest);
  });

  const decisions: PrFlakeQuarantineDecision[] = [];
  for (const prNumber of [...groups.keys()].sort((a, b) => a - b)) {
    const byTest = groups.get(prNumber)!;
    for (const testId of [...byTest.keys()].sort(compareStrings)) {
      const times = byTest.get(testId)!.slice().sort((a, b) => a - b);
      const quarantined = times.length >= threshold;
      decisions.push({
        prNumber,
        testId,
        reportCount: times.length,
        firstReportedAt: times[0],
        lastReportedAt: times[times.length - 1],
        quarantined,
        quarantinedAt: quarantined ? times[threshold - 1] : null,
      });
    }
  }

  return {
    threshold,
    decisions,
    quarantinedCount: decisions.filter((decision) => decision.quarantined).length,
  };
}

/** Describe the tracker as a callable tool with a JSON schema for its input. */
export function buildPrTestFlakeQuarantineTrackerTool(): PrTestFlakeQuarantineTrackerTool {
  return {
    name: "pr_test_flake_quarantine_tracker",
    description:
      "Track repeated test flake reports per pull request and quarantine tests whose report count reaches the threshold.",
    inputSchema: {
      type: "object",
      required: ["records", "threshold"],
      additionalProperties: false,
      properties: {
        records: {
          type: "array",
          items: {
            type: "object",
            required: ["prNumber", "testId", "reportedAt"],
            additionalProperties: false,
            properties: {
              prNumber: { type: "integer", minimum: 1 },
              testId: { type: "string", minLength: 1 },
              reportedAt: { type: "number" },
            },
          },
        },
        threshold: { type: "integer", minimum: 1 },
      },
    },
    run: (input) => trackPrTestFlakeQuarantine(input.records, input.threshold),
  };
}
