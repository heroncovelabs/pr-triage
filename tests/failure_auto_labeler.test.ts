import { describe, expect, it } from "vitest";
import { classifyFailure, type FailureCategory } from "../src/classify.js";
import {
  CATEGORY_LABELS,
  CI_LABELS,
  labelsForFailures,
  planFailureLabels,
} from "../src/failure_auto_labeler.js";

describe("labelsForFailures", () => {
  it("maps every failure category to its managed label", () => {
    expect(CATEGORY_LABELS).toEqual({
      code_regression: "ci:regression",
      env_flake: "ci:flake",
      timeout: "ci:flake",
      type_or_lint: "ci:typecheck",
      dependency_or_lockfile: "ci:infra",
    });
    for (const label of Object.values(CATEGORY_LABELS)) {
      expect(CI_LABELS).toContain(label);
    }
  });

  it("returns no labels for no failures", () => {
    expect(labelsForFailures([])).toEqual([]);
  });

  it("deduplicates and emits labels in canonical order regardless of input order", () => {
    const failures = [
      { category: "dependency_or_lockfile" },
      { category: "timeout" },
      { category: "type_or_lint" },
      { category: "env_flake" },
      { category: "code_regression" },
      { category: "type_or_lint" },
    ] as const;
    const expected = ["ci:regression", "ci:flake", "ci:typecheck", "ci:infra"];
    expect(labelsForFailures(failures)).toEqual(expected);
    expect(labelsForFailures([...failures].reverse())).toEqual(expected);
  });

  it("drops failures below the confidence threshold", () => {
    const failures = [
      { category: "code_regression", confidence: 0.9 },
      { category: "env_flake", confidence: 0.3 },
      { category: "type_or_lint", confidence: 0.5 },
    ] as const;
    expect(labelsForFailures(failures, { minConfidence: 0.5 })).toEqual([
      "ci:regression",
      "ci:typecheck",
    ]);
    expect(labelsForFailures(failures)).toEqual(["ci:regression", "ci:flake", "ci:typecheck"]);
  });

  it("treats missing confidence as fully confident and NaN as unusable", () => {
    expect(labelsForFailures([{ category: "timeout" }], { minConfidence: 1 })).toEqual([
      "ci:flake",
    ]);
    expect(labelsForFailures([{ category: "timeout", confidence: Number.NaN }])).toEqual([]);
  });

  it("ignores unknown categories from untrusted input", () => {
    const failures = [
      { category: "not_a_category" as FailureCategory },
      { category: "toString" as FailureCategory },
      { category: "code_regression" as FailureCategory },
    ];
    expect(labelsForFailures(failures)).toEqual(["ci:regression"]);
  });

  it("labels real classifier output", () => {
    const typeError = classifyFailure("src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.");
    const flake = classifyFailure("Error: connect ECONNREFUSED 127.0.0.1:5432");
    expect(labelsForFailures([typeError, flake])).toEqual(["ci:flake", "ci:typecheck"]);
  });
});

describe("planFailureLabels", () => {
  it("adds missing labels to an unlabeled PR", () => {
    expect(planFailureLabels([{ category: "code_regression" }], [])).toEqual({
      desired: ["ci:regression"],
      add: ["ci:regression"],
      remove: [],
    });
  });

  it("is a no-op when the PR already carries exactly the desired labels", () => {
    expect(
      planFailureLabels([{ category: "env_flake" }], ["ci:flake", "bug"]),
    ).toEqual({ desired: ["ci:flake"], add: [], remove: [] });
  });

  it("removes stale managed labels and never touches unmanaged ones", () => {
    const plan = planFailureLabels(
      [{ category: "type_or_lint" }],
      ["needs-review", "ci:infra", "ci:regression", "ci:other", "ci"],
    );
    expect(plan).toEqual({
      desired: ["ci:typecheck"],
      add: ["ci:typecheck"],
      remove: ["ci:regression", "ci:infra"],
    });
  });

  it("removes every managed label when there are no failures", () => {
    expect(planFailureLabels([], ["ci:infra", "ci:flake", "enhancement"])).toEqual({
      desired: [],
      add: [],
      remove: ["ci:flake", "ci:infra"],
    });
  });

  it("matches existing labels case-insensitively and removes them as spelled on the PR", () => {
    const plan = planFailureLabels(
      [{ category: "dependency_or_lockfile" }],
      [" CI:Infra ", "CI:Flake", "ci:flake"],
    );
    expect(plan).toEqual({
      desired: ["ci:infra"],
      add: [],
      remove: ["CI:Flake", "ci:flake"],
    });
  });

  it("does not repeat duplicate stale labels", () => {
    expect(planFailureLabels([], ["ci:flake", "ci:flake"]).remove).toEqual(["ci:flake"]);
  });

  it("applies the confidence threshold before diffing", () => {
    const plan = planFailureLabels(
      [{ category: "code_regression", confidence: 0.2 }],
      ["ci:regression"],
      { minConfidence: 0.5 },
    );
    expect(plan).toEqual({ desired: [], add: [], remove: ["ci:regression"] });
  });

  it("is deterministic and does not mutate its inputs", () => {
    const failures = [{ category: "timeout" }, { category: "code_regression" }] as const;
    const current = ["ci:infra", "bug"];
    const first = planFailureLabels(failures, current);
    const second = planFailureLabels(failures, current);
    expect(second).toEqual(first);
    expect(current).toEqual(["ci:infra", "bug"]);
    expect(first).toEqual({
      desired: ["ci:regression", "ci:flake"],
      add: ["ci:regression", "ci:flake"],
      remove: ["ci:infra"],
    });
  });
});
