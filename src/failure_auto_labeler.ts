// Maps triaged CI failure classes to GitHub PR labels.
//
// Zero runtime dependencies. Given the failure categories produced by
// `classifyFailure` and the labels currently on a pull request, it computes
// the managed `ci:*` labels the PR should carry plus the add/remove diff
// needed to get there. Labels it does not manage are never touched, label
// names compare case-insensitively (as on GitHub), and every list is emitted
// in a fixed order so the same input always yields the same plan.

import type { FailureCategory } from "./classify.js";

/** Every label this module manages, in canonical output order. */
export const CI_LABELS = ["ci:regression", "ci:flake", "ci:typecheck", "ci:infra"] as const;

export type CiLabel = (typeof CI_LABELS)[number];

/** Label applied for each failure category reported by the classifier. */
export const CATEGORY_LABELS: Readonly<Record<FailureCategory, CiLabel>> = {
  code_regression: "ci:regression",
  env_flake: "ci:flake",
  timeout: "ci:flake",
  type_or_lint: "ci:typecheck",
  dependency_or_lockfile: "ci:infra",
};

export interface TriagedFailure {
  category: FailureCategory;
  /** Classifier confidence in [0, 1]; omitted means fully confident. */
  confidence?: number;
}

export interface FailureLabelOptions {
  /** Failures below this confidence do not produce a label. Defaults to 0. */
  minConfidence?: number;
}

export interface LabelPlan {
  /** Managed labels the PR should carry after the plan is applied. */
  desired: CiLabel[];
  /** Managed labels missing from the PR. */
  add: CiLabel[];
  /** Managed labels on the PR that no longer apply, spelled as they appear on the PR. */
  remove: string[];
}

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase();
}

function managedLabel(label: string): CiLabel | null {
  const normalized = normalizeLabel(label);
  return CI_LABELS.find((managed) => managed === normalized) ?? null;
}

function labelForFailure(failure: TriagedFailure, minConfidence: number): CiLabel | null {
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, failure.category)) return null;
  const confidence = failure.confidence ?? 1;
  if (!Number.isFinite(confidence) || confidence < minConfidence) return null;
  return CATEGORY_LABELS[failure.category];
}

/** Managed labels implied by the triaged failures, deduplicated and in canonical order. */
export function labelsForFailures(
  failures: readonly TriagedFailure[],
  options: FailureLabelOptions = {},
): CiLabel[] {
  const minConfidence = options.minConfidence ?? 0;
  const wanted = new Set<CiLabel>();
  for (const failure of failures) {
    const label = labelForFailure(failure, minConfidence);
    if (label !== null) wanted.add(label);
  }
  return CI_LABELS.filter((label) => wanted.has(label));
}

/** Diffs the labels implied by `failures` against the labels currently on the PR. */
export function planFailureLabels(
  failures: readonly TriagedFailure[],
  currentLabels: readonly string[],
  options: FailureLabelOptions = {},
): LabelPlan {
  const desired = labelsForFailures(failures, options);
  const desiredSet = new Set<CiLabel>(desired);
  const present = new Set<CiLabel>();
  const remove = new Set<string>();

  for (const label of currentLabels) {
    const managed = managedLabel(label);
    if (managed === null) continue;
    present.add(managed);
    if (!desiredSet.has(managed)) remove.add(label);
  }

  const order = (label: string): number => CI_LABELS.indexOf(managedLabel(label) as CiLabel);
  return {
    desired,
    add: desired.filter((label) => !present.has(label)),
    remove: [...remove].sort((a, b) => order(a) - order(b) || (a < b ? -1 : a > b ? 1 : 0)),
  };
}
