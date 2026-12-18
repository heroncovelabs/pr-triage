// Deterministic retry advice for a failing CI run.
//
// Decides whether a failing run looks like a transient infrastructure/network
// problem (worth a retry) or a deterministic code regression (a retry will not
// help). This module has zero runtime dependencies beyond the sibling history
// helper and treats its inputs as read-only. The same input always produces
// the same output.

import { assessAgainstHistory } from "./history.js";
import type { HistoryRun } from "./history.js";

export interface RetryFailure {
  /** Stable test identifier used to look up base-branch history. */
  testId?: string | null;
  /** Failure message or log excerpt for this failure. */
  message: string;
}

export type FailureKind = "transient" | "deterministic" | "unknown";

export type RetryClassification = FailureKind;

export type RetryReasonCode =
  // Transient signals found in the failure text.
  | "NETWORK_ERROR"
  | "DNS_FAILURE"
  | "NETWORK_TIMEOUT"
  | "TEST_TIMEOUT"
  | "RATE_LIMITED"
  | "UPSTREAM_UNAVAILABLE"
  | "RESOURCE_EXHAUSTED"
  | "RUNNER_LOST"
  // Deterministic signals found in the failure text.
  | "ASSERTION_FAILURE"
  | "TYPECHECK_OR_LINT_ERROR"
  | "RUNTIME_ERROR"
  | "MISSING_MODULE"
  // Signals derived from base-branch history.
  | "KNOWN_FLAKY_TEST"
  | "PERSISTENT_BASE_FAILURE"
  | "STABLE_ON_BASE"
  // Fallbacks.
  | "UNRECOGNIZED_FAILURE"
  | "NO_FAILURES";

export interface FailureVerdict {
  testId: string | null;
  kind: FailureKind;
  reasons: RetryReasonCode[];
}

export interface RetryAdvice {
  classification: RetryClassification;
  shouldRetry: boolean;
  /** Unique reason codes across all failures, in canonical order. */
  reasons: RetryReasonCode[];
  counts: Record<FailureKind, number>;
  /** One verdict per input failure, in input order. */
  failures: FailureVerdict[];
}

interface TextRule {
  readonly code: RetryReasonCode;
  readonly pattern: RegExp;
}

const TRANSIENT_RULES: readonly TextRule[] = [
  {
    code: "NETWORK_ERROR",
    pattern:
      /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EPIPE)\b|\bsocket hang up\b|\bConnection (?:refused|reset)\b|\bNetwork is unreachable\b|\bClient network socket disconnected\b/i,
  },
  {
    code: "DNS_FAILURE",
    pattern:
      /\b(?:ENOTFOUND|EAI_AGAIN)\b|\bgetaddrinfo\b|\bCould not resolve host\b|\bTemporary failure in name resolution\b/i,
  },
  {
    code: "NETWORK_TIMEOUT",
    pattern:
      /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT)\b|\bConnection timed out\b|\bRead timed out\b|\bi\/o timeout\b|\bdeadline exceeded\b/i,
  },
  {
    code: "TEST_TIMEOUT",
    pattern:
      /\btimed out in \d+\s*m?s\b|\bExceeded timeout of \d+\s*m?s\b|\bTimeout of \d+\s*m?s exceeded\b|\bTimeoutError\b/i,
  },
  {
    code: "RATE_LIMITED",
    pattern: /\b429\b|\bToo Many Requests\b|\brate[ -]?limit(?:ed)?\b/i,
  },
  {
    code: "UPSTREAM_UNAVAILABLE",
    pattern: /\b50[234]\b[^\n]*\b(?:Bad Gateway|Service Unavailable|Gateway Time-?out)\b/i,
  },
  {
    code: "RESOURCE_EXHAUSTED",
    pattern:
      /\b(?:ENOMEM|ENOSPC|EMFILE|OOMKilled)\b|\bOut of memory\b|\bNo space left on device\b|\bToo many open files\b|\bexit code 137\b/i,
  },
  {
    code: "RUNNER_LOST",
    pattern:
      /\breceived a shutdown signal\b|\bLost communication with the server\b|\bCannot connect to the Docker daemon\b/i,
  },
];

const DETERMINISTIC_RULES: readonly TextRule[] = [
  {
    code: "ASSERTION_FAILURE",
    pattern:
      /\bAssertionError\b|\bexpected\b[^\n]*\bto (?:be|equal|have|match|contain|throw)\b|^\s*(?:Expected|Received):|\bassert(?:ion)?\b[^\n]*\bfailed\b|\bsnapshot\b[^\n]*\bmismatch/im,
  },
  {
    code: "TYPECHECK_OR_LINT_ERROR",
    pattern:
      /\berror TS\d+\b|\bis not assignable to type\b|\bCannot find name\b|\b\d+ problems? \(\d+ errors?/i,
  },
  {
    code: "RUNTIME_ERROR",
    pattern:
      /\b(?:TypeError|ReferenceError|SyntaxError|RangeError):|\bCannot read propert(?:y|ies) of\b|\bpanicked at\b/,
  },
  {
    code: "MISSING_MODULE",
    pattern: /\bCannot find module\b|\bModuleNotFoundError\b|\bNo module named\b/,
  },
];

// Canonical order used to sort reason codes deterministically.
const REASON_ORDER: readonly RetryReasonCode[] = [
  ...TRANSIENT_RULES.map((rule) => rule.code),
  ...DETERMINISTIC_RULES.map((rule) => rule.code),
  "KNOWN_FLAKY_TEST",
  "PERSISTENT_BASE_FAILURE",
  "STABLE_ON_BASE",
  "UNRECOGNIZED_FAILURE",
  "NO_FAILURES",
];

function matchCodes(rules: readonly TextRule[], message: string): RetryReasonCode[] {
  return rules.filter((rule) => rule.pattern.test(message)).map((rule) => rule.code);
}

function sortReasons(codes: Iterable<RetryReasonCode>): RetryReasonCode[] {
  return [...new Set(codes)].sort((a, b) => REASON_ORDER.indexOf(a) - REASON_ORDER.indexOf(b));
}

// Precedence, strongest first: a test that also fails on base, deterministic
// text, transient text, a known-flaky history, a test that is stable on base.
function judgeFailure(failure: RetryFailure, historyCode: RetryReasonCode | null): FailureVerdict {
  const testId = failure.testId ?? null;
  const transient = matchCodes(TRANSIENT_RULES, failure.message);
  const deterministic = matchCodes(DETERMINISTIC_RULES, failure.message);
  const reasons = sortReasons([
    ...transient,
    ...deterministic,
    ...(historyCode === null ? [] : [historyCode]),
  ]);

  let kind: FailureKind = "unknown";
  if (historyCode === "PERSISTENT_BASE_FAILURE" || deterministic.length > 0) {
    kind = "deterministic";
  } else if (transient.length > 0 || historyCode === "KNOWN_FLAKY_TEST") {
    kind = "transient";
  } else if (historyCode === "STABLE_ON_BASE") {
    kind = "deterministic";
  }

  if (reasons.length === 0) reasons.push("UNRECOGNIZED_FAILURE");
  return { testId, kind, reasons };
}

function historyCodes(
  failures: readonly RetryFailure[],
  history: readonly HistoryRun[],
): Map<string, RetryReasonCode> {
  const testIds = failures
    .map((failure) => failure.testId)
    .filter((testId): testId is string => typeof testId === "string" && testId !== "");

  const codes = new Map<string, RetryReasonCode>();
  for (const assessment of assessAgainstHistory(testIds, history)) {
    if (assessment.sampleSize === 0) continue;
    if (assessment.verdict === "persistent_base_failure") {
      codes.set(assessment.testId, "PERSISTENT_BASE_FAILURE");
    } else if (assessment.verdict === "known_flake") {
      codes.set(assessment.testId, "KNOWN_FLAKY_TEST");
    } else {
      codes.set(assessment.testId, "STABLE_ON_BASE");
    }
  }
  return codes;
}

/**
 * Advise whether a failing CI run is worth retrying.
 *
 * The run is "transient" (retry) only when every failure has transient
 * evidence; any deterministic failure makes it "deterministic" (do not
 * retry); otherwise it is "unknown" (do not retry blindly).
 */
export function adviseRetry(
  failures: readonly RetryFailure[],
  history: readonly HistoryRun[] = [],
): RetryAdvice {
  failures.forEach((failure, index) => {
    if (typeof failure?.message !== "string") {
      throw new TypeError(`Invalid failure at index ${index}: expected a string message`);
    }
  });

  if (failures.length === 0) {
    return {
      classification: "unknown",
      shouldRetry: false,
      reasons: ["NO_FAILURES"],
      counts: { transient: 0, deterministic: 0, unknown: 0 },
      failures: [],
    };
  }

  const codesByTestId = historyCodes(failures, history);
  const verdicts = failures.map((failure) =>
    judgeFailure(failure, codesByTestId.get(failure.testId ?? "") ?? null),
  );

  const counts: Record<FailureKind, number> = { transient: 0, deterministic: 0, unknown: 0 };
  for (const verdict of verdicts) counts[verdict.kind] += 1;

  let classification: RetryClassification = "unknown";
  if (counts.deterministic > 0) {
    classification = "deterministic";
  } else if (counts.transient === verdicts.length) {
    classification = "transient";
  }

  return {
    classification,
    shouldRetry: classification === "transient",
    reasons: sortReasons(verdicts.flatMap((verdict) => verdict.reasons)),
    counts,
    failures: verdicts,
  };
}
