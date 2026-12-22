import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_BEHIND,
  buildPrReadinessGateReport,
  type ReadinessSignal,
} from "../src/pr_readiness_gate_report.js";

const ALL_KINDS = ["tests", "typecheck", "approvals", "mergeability", "stale-base"];

/** A full set of passing signals; `overrides` replace the signal of the same kind. */
function signals(...overrides: ReadinessSignal[]): ReadinessSignal[] {
  const base: ReadinessSignal[] = [
    { kind: "tests", status: "passed" },
    { kind: "typecheck", status: "passed" },
    { kind: "approvals", required: 2, approved: 2 },
    { kind: "mergeability", state: "mergeable" },
    { kind: "stale-base", behindBy: 0 },
  ];
  return base.map((signal) => overrides.find((o) => o.kind === signal.kind) ?? signal);
}

describe("buildPrReadinessGateReport: happy paths", () => {
  it("passes when every signal is green", () => {
    expect(buildPrReadinessGateReport(signals())).toEqual({
      verdict: "pass",
      ready: true,
      reasons: [],
      evaluated: ALL_KINDS,
      missing: [],
      summary: "PR ready: all 5 readiness signals pass.",
    });
  });

  it("passes with more approvals than required and zero failure counts", () => {
    const report = buildPrReadinessGateReport(
      signals(
        { kind: "tests", status: "passed", failedCount: 0 },
        { kind: "typecheck", status: "passed", errorCount: 0 },
        { kind: "approvals", required: 1, approved: 3, changesRequested: 0 },
      ),
    );
    expect(report.verdict).toBe("pass");
  });

  it("passes when zero approvals are required", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "approvals", required: 0, approved: 0 }));
    expect(report.ready).toBe(true);
  });

  it("tolerates a base lag up to maxBehind", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "stale-base", behindBy: 5, maxBehind: 5 }));
    expect(report.ready).toBe(true);
  });
});

describe("buildPrReadinessGateReport: blocking signals", () => {
  it("blocks on failing tests with a count", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "tests", status: "failed", failedCount: 3 }));
    expect(report.verdict).toBe("block");
    expect(report.ready).toBe(false);
    expect(report.reasons).toEqual([
      { kind: "tests", code: "tests-failed", message: "Tests failed with 3 failing tests." },
    ]);
    expect(report.summary).toBe("PR blocked: 1 blocking reason (tests).");
  });

  it("blocks on failing tests without a count", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "tests", status: "failed" }));
    expect(report.reasons).toEqual([{ kind: "tests", code: "tests-failed", message: "Tests failed." }]);
  });

  it("blocks on tests reported as passed with failures", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "tests", status: "passed", failedCount: 1 }));
    expect(report.reasons).toEqual([
      { kind: "tests", code: "tests-failed", message: "Tests reported as passed but with 1 failing test." },
    ]);
  });

  it("blocks on pending tests and typecheck", () => {
    const report = buildPrReadinessGateReport(
      signals({ kind: "tests", status: "pending" }, { kind: "typecheck", status: "pending" }),
    );
    expect(report.reasons.map((r) => r.code)).toEqual(["tests-pending", "typecheck-pending"]);
    expect(report.reasons[1].message).toBe("Typecheck still running.");
  });

  it("blocks on typecheck errors", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "typecheck", status: "failed", errorCount: 1 }));
    expect(report.reasons).toEqual([
      { kind: "typecheck", code: "typecheck-failed", message: "Typecheck failed with 1 type error." },
    ]);
  });

  it("blocks on insufficient approvals and requested changes", () => {
    const report = buildPrReadinessGateReport(
      signals({ kind: "approvals", required: 2, approved: 1, changesRequested: 1 }),
    );
    expect(report.reasons).toEqual([
      { kind: "approvals", code: "insufficient-approvals", message: "Has 1 of 2 required approvals." },
      { kind: "approvals", code: "changes-requested", message: "1 reviewer requested changes." },
    ]);
    expect(report.summary).toBe("PR blocked: 2 blocking reasons (approvals).");
  });

  it("blocks on requested changes even with enough approvals", () => {
    const report = buildPrReadinessGateReport(
      signals({ kind: "approvals", required: 1, approved: 2, changesRequested: 2 }),
    );
    expect(report.reasons.map((r) => r.message)).toEqual(["2 reviewers requested changes."]);
  });

  it("blocks on merge conflicts and unknown mergeability", () => {
    expect(buildPrReadinessGateReport(signals({ kind: "mergeability", state: "conflicting" })).reasons).toEqual([
      { kind: "mergeability", code: "merge-conflict", message: "Branch has merge conflicts with the base." },
    ]);
    expect(buildPrReadinessGateReport(signals({ kind: "mergeability", state: "unknown" })).reasons).toEqual([
      { kind: "mergeability", code: "mergeability-unknown", message: "Mergeability has not been computed yet." },
    ]);
  });

  it("blocks a stale base using the default tolerance", () => {
    expect(DEFAULT_MAX_BEHIND).toBe(0);
    const report = buildPrReadinessGateReport(signals({ kind: "stale-base", behindBy: 1 }));
    expect(report.reasons).toEqual([
      { kind: "stale-base", code: "stale-base", message: "Branch is 1 commit behind the base (allowed: 0)." },
    ]);
  });

  it("blocks a stale base beyond an explicit maxBehind", () => {
    const report = buildPrReadinessGateReport(signals({ kind: "stale-base", behindBy: 12, maxBehind: 10 }));
    expect(report.reasons[0].message).toBe("Branch is 12 commits behind the base (allowed: 10).");
  });
});

describe("buildPrReadinessGateReport: edge cases", () => {
  it("blocks on every kind when no signals are given", () => {
    const report = buildPrReadinessGateReport([]);
    expect(report.verdict).toBe("block");
    expect(report.evaluated).toEqual([]);
    expect(report.missing).toEqual(ALL_KINDS);
    expect(report.reasons.map((r) => [r.kind, r.code])).toEqual(ALL_KINDS.map((kind) => [kind, "missing-signal"]));
    expect(report.reasons[0].message).toBe("No tests signal was reported.");
    expect(report.summary).toBe(`PR blocked: 5 blocking reasons (${ALL_KINDS.join(", ")}).`);
  });

  it("blocks when a single kind is missing", () => {
    const report = buildPrReadinessGateReport(signals().filter((s) => s.kind !== "typecheck"));
    expect(report.missing).toEqual(["typecheck"]);
    expect(report.evaluated).toEqual(["tests", "approvals", "mergeability", "stale-base"]);
    expect(report.reasons).toEqual([
      { kind: "typecheck", code: "missing-signal", message: "No typecheck signal was reported." },
    ]);
  });

  it("blocks when any duplicate signal of a kind blocks", () => {
    const report = buildPrReadinessGateReport([...signals(), { kind: "tests", status: "failed" }]);
    expect(report.reasons.map((r) => r.code)).toEqual(["tests-failed"]);
  });

  it("de-duplicates identical reasons from repeated signals", () => {
    const conflict: ReadinessSignal = { kind: "mergeability", state: "conflicting" };
    const report = buildPrReadinessGateReport([...signals(conflict), conflict, conflict]);
    expect(report.reasons).toHaveLength(1);
  });

  it("flags non-integer or negative counts as invalid signals", () => {
    const report = buildPrReadinessGateReport(
      signals(
        { kind: "tests", status: "failed", failedCount: -1 },
        { kind: "typecheck", status: "passed", errorCount: 1.5 },
        { kind: "approvals", required: Number.NaN, approved: 1 },
        { kind: "stale-base", behindBy: 3, maxBehind: -2 },
      ),
    );
    expect(report.reasons.map((r) => [r.kind, r.code])).toEqual([
      ["tests", "invalid-signal"],
      ["typecheck", "invalid-signal"],
      ["approvals", "invalid-signal"],
      ["stale-base", "invalid-signal"],
    ]);
    expect(report.reasons[0].message).toBe("Invalid tests signal: failing test count must be a non-negative integer.");
  });

  it("flags unrecognised status and state values as invalid signals", () => {
    const report = buildPrReadinessGateReport(
      signals(
        { kind: "tests", status: "skipped" } as unknown as ReadinessSignal,
        { kind: "mergeability", state: "blocked" } as unknown as ReadinessSignal,
      ),
    );
    expect(report.reasons).toEqual([
      { kind: "tests", code: "invalid-signal", message: 'Invalid tests signal: unknown status "skipped".' },
      { kind: "mergeability", code: "invalid-signal", message: 'Invalid mergeability signal: unknown state "blocked".' },
    ]);
  });

  it("ignores signals of unknown kinds", () => {
    const report = buildPrReadinessGateReport([...signals(), { kind: "lint" } as unknown as ReadinessSignal]);
    expect(report.ready).toBe(true);
    expect(report.evaluated).toEqual(ALL_KINDS);
  });

  it("produces the same report regardless of input order", () => {
    const input = signals(
      { kind: "tests", status: "failed", failedCount: 2 },
      { kind: "approvals", required: 2, approved: 0, changesRequested: 1 },
      { kind: "mergeability", state: "conflicting" },
      { kind: "stale-base", behindBy: 4 },
    );
    const forward = buildPrReadinessGateReport(input);
    const reversed = buildPrReadinessGateReport([...input].reverse());
    expect(reversed).toEqual(forward);
    expect(forward.reasons.map((r) => r.code)).toEqual([
      "tests-failed",
      "insufficient-approvals",
      "changes-requested",
      "merge-conflict",
      "stale-base",
    ]);
    expect(forward.summary).toBe("PR blocked: 5 blocking reasons (tests, approvals, mergeability, stale-base).");
  });

  it("does not mutate the input signals", () => {
    const input = signals({ kind: "tests", status: "failed" });
    const snapshot = JSON.parse(JSON.stringify(input));
    buildPrReadinessGateReport(input);
    expect(input).toEqual(snapshot);
  });
});
