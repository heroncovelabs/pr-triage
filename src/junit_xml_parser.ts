// Failure-focused view over JUnit XML reports for language-agnostic CI triage.
//
// Builds on the zero-dependency reader in ./junit.ts and keeps only what triage
// needs: the failed and errored test cases with their suite, classname, stack
// trace and duration, plus run totals. Output follows document order, so the
// same input always yields the same report.

import { parseJunitXml } from "./junit.js";
import type { JunitTestCase } from "./junit.js";

export interface JunitFailedTestCase {
  suite: string;
  classname: string | null;
  name: string;
  // "failure" for assertion failures, "error" for unexpected exceptions.
  kind: "failure" | "error";
  failureType: string | null;
  message: string | null;
  // Trimmed <failure>/<error> body, usually a stack trace.
  stackTrace: string | null;
  durationSeconds: number | null;
  file: string | null;
  line: number | null;
}

export interface JunitFailureReport {
  totalTests: number;
  passed: number;
  failed: number;
  errored: number;
  skipped: number;
  // Sum of known test case durations, rounded to microseconds to avoid float noise.
  totalDurationSeconds: number;
  failures: JunitFailedTestCase[];
}

function toFailedTestCase(suite: string, testCase: JunitTestCase): JunitFailedTestCase {
  return {
    suite,
    classname: testCase.classname,
    name: testCase.name,
    kind: testCase.outcome === "error" ? "error" : "failure",
    failureType: testCase.failureType,
    message: testCase.message,
    stackTrace: testCase.details,
    durationSeconds: testCase.durationSeconds,
    file: testCase.file,
    line: testCase.line,
  };
}

/** Parses JUnit XML and extracts failed/errored test cases in document order; malformed input never throws. */
export function parseJunitFailures(xmlText: string): JunitFailureReport {
  const report: JunitFailureReport = {
    totalTests: 0,
    passed: 0,
    failed: 0,
    errored: 0,
    skipped: 0,
    totalDurationSeconds: 0,
    failures: [],
  };
  let durationMicros = 0;

  for (const suite of parseJunitXml(xmlText)) {
    for (const testCase of suite.testCases) {
      report.totalTests++;
      if (testCase.durationSeconds !== null) durationMicros += Math.round(testCase.durationSeconds * 1e6);
      switch (testCase.outcome) {
        case "passed":
          report.passed++;
          break;
        case "skipped":
          report.skipped++;
          break;
        case "failed":
          report.failed++;
          report.failures.push(toFailedTestCase(suite.name, testCase));
          break;
        case "error":
          report.errored++;
          report.failures.push(toFailedTestCase(suite.name, testCase));
          break;
      }
    }
  }

  report.totalDurationSeconds = durationMicros / 1e6;
  return report;
}
