// Configurable CI exit-code policies and a matching shields.io endpoint badge.
//
// Zero runtime dependencies: the policy decision is a pure function of the
// policy name and the failure counts, and the badge is derived from that
// decision so the exit code and the badge always describe the same outcome.

import type { ShieldEndpoint } from "./badge.js";

/**
 * - `fail-on-regression`: fail only when the change introduced new failures.
 * - `fail-on-any`: fail on any failure, including pre-existing ones.
 * - `advisory-only`: never fail; failures are reported but do not block.
 */
export type ExitPolicy = "fail-on-regression" | "fail-on-any" | "advisory-only";

export const EXIT_POLICIES: readonly ExitPolicy[] = Object.freeze([
  "fail-on-regression",
  "fail-on-any",
  "advisory-only",
]);

export const DEFAULT_EXIT_POLICY: ExitPolicy = "fail-on-regression";

export const EXIT_SUCCESS = 0;
export const EXIT_FAILURE = 1;

export interface FailureCounts {
  /** Failures introduced by the change under test. */
  regressions: number;
  /** Failures that were already present before the change. */
  preexisting: number;
}

export interface ExitPolicyDecision extends FailureCounts {
  policy: ExitPolicy;
  exitCode: typeof EXIT_SUCCESS | typeof EXIT_FAILURE;
  shouldFail: boolean;
  reason: string;
}

export interface PolicyBadgeOptions {
  /** Left-hand badge text; defaults to "ci". */
  label?: string;
}

const DEFAULT_LABEL = "ci";

function assertValidCount(name: string, count: number): void {
  // Number.isSafeInteger rejects NaN, infinities, fractions, and unsafe values.
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(
      `${name} must be a non-negative safe integer, received ${String(count)}`,
    );
  }
}

function isExitPolicy(value: string): value is ExitPolicy {
  return (EXIT_POLICIES as readonly string[]).includes(value);
}

/**
 * Parses a policy name from configuration (CLI flag, env var, YAML input).
 * Surrounding whitespace and letter case are ignored; underscores are accepted
 * in place of hyphens. Unknown names throw so misconfiguration is not silent.
 */
export function parseExitPolicy(value: string): ExitPolicy {
  // toLowerCase is locale-independent; toLocaleLowerCase would vary by host.
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  if (isExitPolicy(normalized)) return normalized;
  throw new RangeError(
    `unknown exit policy ${JSON.stringify(value)}; expected one of ${EXIT_POLICIES.join(", ")}`,
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function failingCount(policy: ExitPolicy, counts: FailureCounts): number {
  switch (policy) {
    case "fail-on-regression":
      return counts.regressions;
    case "fail-on-any":
      return counts.regressions + counts.preexisting;
    case "advisory-only":
      return 0;
  }
}

function describeDecision(
  policy: ExitPolicy,
  counts: FailureCounts,
  shouldFail: boolean,
): string {
  const total = counts.regressions + counts.preexisting;
  if (total === 0) return "no failures";
  if (shouldFail) {
    return policy === "fail-on-any"
      ? `${plural(total, "failure")} under fail-on-any`
      : `${plural(counts.regressions, "regression")} under fail-on-regression`;
  }
  if (policy === "advisory-only") {
    return `${plural(total, "failure")} reported as advisory only`;
  }
  return `${plural(counts.preexisting, "pre-existing failure")} ignored under fail-on-regression`;
}

/** Decides the process exit code for the given policy and failure counts. */
export function evaluateExitPolicy(
  policy: ExitPolicy,
  counts: FailureCounts,
): ExitPolicyDecision {
  if (!isExitPolicy(policy)) {
    throw new RangeError(`unknown exit policy ${JSON.stringify(policy)}`);
  }
  assertValidCount("regressions", counts.regressions);
  assertValidCount("preexisting", counts.preexisting);

  const shouldFail = failingCount(policy, counts) > 0;
  return {
    policy,
    regressions: counts.regressions,
    preexisting: counts.preexisting,
    exitCode: shouldFail ? EXIT_FAILURE : EXIT_SUCCESS,
    shouldFail,
    reason: describeDecision(policy, counts, shouldFail),
  };
}

// Collapse whitespace and control characters so configured labels cannot
// introduce line breaks or raw control bytes into the badge.
function normalizeForDisplay(text: string): string {
  return text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

function badgeMessage(decision: ExitPolicyDecision): string {
  const parts: string[] = [];
  if (decision.regressions > 0) {
    parts.push(plural(decision.regressions, "regression"));
  }
  if (decision.preexisting > 0) {
    parts.push(`${decision.preexisting} pre-existing`);
  }
  return parts.length === 0 ? "passing" : parts.join(", ");
}

// Red blocks the build, yellow reports failures that did not block it.
function badgeColor(decision: ExitPolicyDecision): string {
  if (decision.shouldFail) return "red";
  if (decision.regressions + decision.preexisting > 0) return "yellow";
  return "brightgreen";
}

/** Builds a shields.io endpoint payload describing an exit-policy decision. */
export function buildPolicyBadge(
  decision: ExitPolicyDecision,
  options: PolicyBadgeOptions = {},
): ShieldEndpoint {
  const label = normalizeForDisplay(options.label ?? DEFAULT_LABEL) || DEFAULT_LABEL;
  return {
    schemaVersion: 1,
    label,
    message: badgeMessage(decision),
    color: badgeColor(decision),
  };
}

/** Serializes the endpoint payload as the JSON file shields.io fetches. */
export function renderPolicyBadgeJson(
  decision: ExitPolicyDecision,
  options: PolicyBadgeOptions = {},
): string {
  return `${JSON.stringify(buildPolicyBadge(decision, options), null, 2)}\n`;
}
