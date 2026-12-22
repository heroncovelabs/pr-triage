// PR readiness gate: aggregates merge-readiness signals into a pass/block report.
//
// Zero runtime dependencies. Each signal (tests, typecheck, approvals,
// mergeability, stale base) is evaluated independently; every signal kind is
// required, so a missing kind blocks the PR. When a kind is reported more than
// once, every report is evaluated and any blocking one blocks. Reasons are
// de-duplicated and sorted by signal kind, code and message, so the same
// signals always produce the same report regardless of input order.

export type CheckStatus = "passed" | "failed" | "pending";

export type ReadinessSignal =
  | { kind: "tests"; status: CheckStatus; failedCount?: number }
  | { kind: "typecheck"; status: CheckStatus; errorCount?: number }
  | { kind: "approvals"; required: number; approved: number; changesRequested?: number }
  | { kind: "mergeability"; state: "mergeable" | "conflicting" | "unknown" }
  | { kind: "stale-base"; behindBy: number; maxBehind?: number };

export type ReadinessKind = ReadinessSignal["kind"];

export type BlockingReasonCode =
  | "missing-signal"
  | "invalid-signal"
  | "tests-failed"
  | "tests-pending"
  | "typecheck-failed"
  | "typecheck-pending"
  | "insufficient-approvals"
  | "changes-requested"
  | "merge-conflict"
  | "mergeability-unknown"
  | "stale-base";

export interface BlockingReason {
  kind: ReadinessKind;
  code: BlockingReasonCode;
  message: string;
}

export interface PrReadinessGateReport {
  verdict: "pass" | "block";
  /** True when there are no blocking reasons. */
  ready: boolean;
  /** Blocking reasons sorted by signal kind, code and message. */
  reasons: BlockingReason[];
  /** Signal kinds present in the input, in canonical order. */
  evaluated: ReadinessKind[];
  /** Signal kinds absent from the input, in canonical order. */
  missing: ReadinessKind[];
  /** One-line human-readable verdict. */
  summary: string;
}

/** Commits behind the base branch tolerated when a stale-base signal sets no `maxBehind`. */
export const DEFAULT_MAX_BEHIND = 0;

const KIND_ORDER: readonly ReadinessKind[] = ["tests", "typecheck", "approvals", "mergeability", "stale-base"];

const CODE_ORDER: readonly BlockingReasonCode[] = [
  "missing-signal",
  "invalid-signal",
  "tests-failed",
  "tests-pending",
  "typecheck-failed",
  "typecheck-pending",
  "insufficient-approvals",
  "changes-requested",
  "merge-conflict",
  "mergeability-unknown",
  "stale-base",
];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function invalid(kind: ReadinessKind, detail: string): BlockingReason {
  return { kind, code: "invalid-signal", message: `Invalid ${kind} signal: ${detail}.` };
}

function evaluateCheck(
  kind: "tests" | "typecheck",
  status: CheckStatus,
  count: number | undefined,
  noun: string,
): BlockingReason[] {
  if (count !== undefined && !isCount(count)) return [invalid(kind, `${noun} count must be a non-negative integer`)];
  const label = kind === "tests" ? "Tests" : "Typecheck";
  if (status === "passed") {
    return count !== undefined && count > 0
      ? [{ kind, code: `${kind}-failed`, message: `${label} reported as passed but with ${plural(count, noun)}.` }]
      : [];
  }
  if (status === "failed") {
    const detail = count !== undefined && count > 0 ? ` with ${plural(count, noun)}` : "";
    return [{ kind, code: `${kind}-failed`, message: `${label} failed${detail}.` }];
  }
  if (status === "pending") return [{ kind, code: `${kind}-pending`, message: `${label} still running.` }];
  return [invalid(kind, `unknown status "${String(status)}"`)];
}

function evaluateSignal(signal: ReadinessSignal): BlockingReason[] {
  switch (signal.kind) {
    case "tests":
      return evaluateCheck("tests", signal.status, signal.failedCount, "failing test");
    case "typecheck":
      return evaluateCheck("typecheck", signal.status, signal.errorCount, "type error");
    case "approvals": {
      const { required, approved, changesRequested = 0 } = signal;
      if (!isCount(required) || !isCount(approved) || !isCount(changesRequested)) {
        return [invalid("approvals", "approval counts must be non-negative integers")];
      }
      const reasons: BlockingReason[] = [];
      if (approved < required) {
        reasons.push({
          kind: "approvals",
          code: "insufficient-approvals",
          message: `Has ${approved} of ${plural(required, "required approval")}.`,
        });
      }
      if (changesRequested > 0) {
        reasons.push({
          kind: "approvals",
          code: "changes-requested",
          message: `${plural(changesRequested, "reviewer")} requested changes.`,
        });
      }
      return reasons;
    }
    case "mergeability":
      if (signal.state === "mergeable") return [];
      if (signal.state === "conflicting") {
        return [{ kind: "mergeability", code: "merge-conflict", message: "Branch has merge conflicts with the base." }];
      }
      if (signal.state === "unknown") {
        return [{ kind: "mergeability", code: "mergeability-unknown", message: "Mergeability has not been computed yet." }];
      }
      return [invalid("mergeability", `unknown state "${String(signal.state)}"`)];
    case "stale-base": {
      const { behindBy, maxBehind = DEFAULT_MAX_BEHIND } = signal;
      if (!isCount(behindBy) || !isCount(maxBehind)) {
        return [invalid("stale-base", "commit counts must be non-negative integers")];
      }
      return behindBy > maxBehind
        ? [
            {
              kind: "stale-base",
              code: "stale-base",
              message: `Branch is ${plural(behindBy, "commit")} behind the base (allowed: ${maxBehind}).`,
            },
          ]
        : [];
    }
  }
}

function compareReasons(a: BlockingReason, b: BlockingReason): number {
  if (a.kind !== b.kind) return KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
  if (a.code !== b.code) return CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code);
  return compareStrings(a.message, b.message);
}

/** Aggregates PR readiness signals into a deterministic pass/block report. */
export function buildPrReadinessGateReport(signals: readonly ReadinessSignal[]): PrReadinessGateReport {
  const known = signals.filter((signal) => KIND_ORDER.includes(signal.kind));
  const present = new Set(known.map((signal) => signal.kind));
  const evaluated = KIND_ORDER.filter((kind) => present.has(kind));
  const missing = KIND_ORDER.filter((kind) => !present.has(kind));

  const found: BlockingReason[] = [
    ...missing.map((kind): BlockingReason => ({
      kind,
      code: "missing-signal",
      message: `No ${kind} signal was reported.`,
    })),
    ...known.flatMap(evaluateSignal),
  ];
  const unique = new Map(found.map((reason) => [JSON.stringify([reason.kind, reason.code, reason.message]), reason]));
  const reasons = [...unique.values()].sort(compareReasons);
  const ready = reasons.length === 0;
  const blockedKinds = KIND_ORDER.filter((kind) => reasons.some((reason) => reason.kind === kind));

  return {
    verdict: ready ? "pass" : "block",
    ready,
    reasons,
    evaluated,
    missing,
    summary: ready
      ? `PR ready: all ${KIND_ORDER.length} readiness signals pass.`
      : `PR blocked: ${plural(reasons.length, "blocking reason")} (${blockedKinds.join(", ")}).`,
  };
}
