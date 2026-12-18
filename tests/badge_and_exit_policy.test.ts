import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXIT_POLICY,
  EXIT_POLICIES,
  buildPolicyBadge,
  evaluateExitPolicy,
  parseExitPolicy,
  renderPolicyBadgeJson,
  type ExitPolicy,
} from "../src/badge_and_exit_policy.js";

const CLEAN = { regressions: 0, preexisting: 0 };
const ONLY_PREEXISTING = { regressions: 0, preexisting: 3 };
const ONLY_REGRESSIONS = { regressions: 2, preexisting: 0 };
const BOTH = { regressions: 1, preexisting: 1 };

const INVALID_COUNTS = [-1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1];

describe("parseExitPolicy", () => {
  it.each(EXIT_POLICIES)("accepts the canonical name %s", (policy) => {
    expect(parseExitPolicy(policy)).toBe(policy);
  });

  it("ignores surrounding whitespace, case, and underscores", () => {
    expect(parseExitPolicy("  FAIL_ON_ANY\n")).toBe("fail-on-any");
    expect(parseExitPolicy("Advisory-Only")).toBe("advisory-only");
  });

  it.each(["", "fail", "fail-on-regressions", "advisory"])(
    "rejects unknown policy %j",
    (value) => {
      expect(() => parseExitPolicy(value)).toThrow(RangeError);
      expect(() => parseExitPolicy(value)).toThrow(/expected one of fail-on-regression, fail-on-any, advisory-only/);
    },
  );

  it("defaults to fail-on-regression", () => {
    expect(DEFAULT_EXIT_POLICY).toBe("fail-on-regression");
  });
});

describe("evaluateExitPolicy", () => {
  it.each([
    ["fail-on-regression", CLEAN, 0],
    ["fail-on-regression", ONLY_PREEXISTING, 0],
    ["fail-on-regression", ONLY_REGRESSIONS, 1],
    ["fail-on-regression", BOTH, 1],
    ["fail-on-any", CLEAN, 0],
    ["fail-on-any", ONLY_PREEXISTING, 1],
    ["fail-on-any", ONLY_REGRESSIONS, 1],
    ["fail-on-any", BOTH, 1],
    ["advisory-only", CLEAN, 0],
    ["advisory-only", ONLY_PREEXISTING, 0],
    ["advisory-only", ONLY_REGRESSIONS, 0],
    ["advisory-only", BOTH, 0],
  ] as const)("%s with %j exits %i", (policy, counts, exitCode) => {
    const decision = evaluateExitPolicy(policy, counts);
    expect(decision.exitCode).toBe(exitCode);
    expect(decision.shouldFail).toBe(exitCode === 1);
    expect(decision.policy).toBe(policy);
    expect(decision.regressions).toBe(counts.regressions);
    expect(decision.preexisting).toBe(counts.preexisting);
  });

  it("explains each outcome", () => {
    expect(evaluateExitPolicy("fail-on-any", CLEAN).reason).toBe("no failures");
    expect(evaluateExitPolicy("fail-on-regression", ONLY_REGRESSIONS).reason).toBe(
      "2 regressions under fail-on-regression",
    );
    expect(evaluateExitPolicy("fail-on-regression", ONLY_PREEXISTING).reason).toBe(
      "3 pre-existing failures ignored under fail-on-regression",
    );
    expect(evaluateExitPolicy("fail-on-any", BOTH).reason).toBe("2 failures under fail-on-any");
    expect(evaluateExitPolicy("advisory-only", { regressions: 1, preexisting: 0 }).reason).toBe(
      "1 failure reported as advisory only",
    );
  });

  it.each(INVALID_COUNTS)("rejects invalid count %s", (count) => {
    expect(() => evaluateExitPolicy("fail-on-any", { regressions: count, preexisting: 0 })).toThrow(
      /regressions must be a non-negative safe integer/,
    );
    expect(() => evaluateExitPolicy("fail-on-any", { regressions: 0, preexisting: count })).toThrow(
      /preexisting must be a non-negative safe integer/,
    );
  });

  it("rejects an unknown policy passed without type checking", () => {
    expect(() => evaluateExitPolicy("strict" as ExitPolicy, CLEAN)).toThrow(RangeError);
  });

  it("does not mutate its input and is deterministic", () => {
    const counts = Object.freeze({ regressions: 4, preexisting: 5 });
    const first = evaluateExitPolicy("fail-on-any", counts);
    expect(evaluateExitPolicy("fail-on-any", counts)).toEqual(first);
    expect(counts).toEqual({ regressions: 4, preexisting: 5 });
  });
});

describe("buildPolicyBadge", () => {
  it("renders a passing badge when there are no failures", () => {
    expect(buildPolicyBadge(evaluateExitPolicy("fail-on-any", CLEAN))).toEqual({
      schemaVersion: 1,
      label: "ci",
      message: "passing",
      color: "brightgreen",
    });
  });

  it("is red when the policy fails the build", () => {
    expect(buildPolicyBadge(evaluateExitPolicy("fail-on-regression", ONLY_REGRESSIONS))).toEqual({
      schemaVersion: 1,
      label: "ci",
      message: "2 regressions",
      color: "red",
    });
    expect(buildPolicyBadge(evaluateExitPolicy("fail-on-any", ONLY_PREEXISTING)).color).toBe("red");
  });

  it("is yellow when failures exist but do not block", () => {
    expect(buildPolicyBadge(evaluateExitPolicy("fail-on-regression", ONLY_PREEXISTING))).toEqual({
      schemaVersion: 1,
      label: "ci",
      message: "3 pre-existing",
      color: "yellow",
    });
    expect(buildPolicyBadge(evaluateExitPolicy("advisory-only", BOTH))).toEqual({
      schemaVersion: 1,
      label: "ci",
      message: "1 regression, 1 pre-existing",
      color: "yellow",
    });
  });

  it("uses a custom label and sanitizes control characters", () => {
    const decision = evaluateExitPolicy("fail-on-any", CLEAN);
    expect(buildPolicyBadge(decision, { label: "  triage\n\u0007tests " }).label).toBe("triage tests");
  });

  it("falls back to the default label when the custom one is blank", () => {
    const decision = evaluateExitPolicy("fail-on-any", CLEAN);
    expect(buildPolicyBadge(decision, { label: " \t\u0000 " }).label).toBe("ci");
  });
});

describe("renderPolicyBadgeJson", () => {
  it("serializes the shields.io endpoint with stable key order and a trailing newline", () => {
    const json = renderPolicyBadgeJson(evaluateExitPolicy("fail-on-regression", BOTH), { label: "pr-triage" });
    expect(json).toBe(
      '{\n  "schemaVersion": 1,\n  "label": "pr-triage",\n  "message": "1 regression, 1 pre-existing",\n  "color": "red"\n}\n',
    );
    expect(JSON.parse(json)).toEqual(
      buildPolicyBadge(evaluateExitPolicy("fail-on-regression", BOTH), { label: "pr-triage" }),
    );
  });
});
