import { describe, expect, it } from "vitest";
import {
  allocateDiffRiskBudget,
  buildDiffRiskBudgetAllocator,
} from "../src/diff_risk_budget_allocator.js";
import type { DiffFileChange } from "../src/diff_risk_budget_allocator.js";

// Line counts chosen so log2(2 + lines) is exact: 2 -> 2, 6 -> 3, 14 -> 4.
const UTIL: DiffFileChange = { path: "src/util.ts", additions: 2, deletions: 0 };
const AUTH: DiffFileChange = { path: "src/auth/login.ts", additions: 4, deletions: 2 };
const README: DiffFileChange = { path: "README.md", additions: 0, deletions: 0 };
const TEST: DiffFileChange = { path: "tests/a.test.ts", additions: 14, deletions: 0 };

describe("allocateDiffRiskBudget", () => {
  it("covers every file when the budget exceeds total risk", () => {
    const report = allocateDiffRiskBudget([UTIL, AUTH, README], 20);

    expect(report).toMatchObject({
      budget: 20,
      totalRisk: 11.25,
      allocated: 11.25,
      unallocated: 8.75,
      withinBudget: true,
      overBudget: [],
    });
    expect(report.files.map((file) => [file.path, file.risk, file.allocated])).toEqual([
      ["src/auth/login.ts", 9, 9],
      ["src/util.ts", 2, 2],
      ["README.md", 0.25, 0.25],
    ]);
    expect(report.files.every((file) => file.mitigations.length === 0)).toBe(true);
  });

  it("weights files by path sensitivity, diff size and coverage delta", () => {
    const [file] = allocateDiffRiskBudget([{ ...AUTH, coverageDelta: -10 }], 100).files;

    expect(file).toMatchObject({
      sensitivityLabel: "security",
      sensitivity: 3,
      changedLines: 6,
      sizeFactor: 3,
      coverageFactor: 1.5,
      risk: 13.5,
    });
  });

  it("lowers risk for coverage gains but never below the floor", () => {
    const report = allocateDiffRiskBudget(
      [
        { ...UTIL, path: "src/a.ts", coverageDelta: 4 },
        { ...UTIL, path: "src/b.ts", coverageDelta: 50 },
        { ...UTIL, path: "src/c.ts", coverageDelta: -100 },
      ],
      100,
    );
    const factors = Object.fromEntries(report.files.map((f) => [f.path, f.coverageFactor]));

    expect(factors).toEqual({ "src/a.ts": 0.8, "src/b.ts": 0.5, "src/c.ts": 3 });
  });

  it("classifies tests, docs, migrations, infra and dependency paths", () => {
    const paths = [
      "tests/auth.test.ts",
      "docs/guide.txt",
      "db/migrations/001_init.sql",
      ".github/workflows/ci.yml",
      "Dockerfile",
      "package-lock.json",
      "services/billing/invoice.ts",
      "src/author.ts",
    ];
    const report = allocateDiffRiskBudget(
      paths.map((path) => ({ path, additions: 1, deletions: 0 })),
      1000,
    );
    const labels = Object.fromEntries(report.files.map((f) => [f.path, f.sensitivityLabel]));

    expect(labels).toEqual({
      "tests/auth.test.ts": "tests",
      "docs/guide.txt": "docs",
      "db/migrations/001_init.sql": "database",
      ".github/workflows/ci.yml": "infrastructure",
      Dockerfile: "infrastructure",
      "package-lock.json": "dependencies",
      "services/billing/invoice.ts": "payments",
      "src/author.ts": "default",
    });
  });

  it("shares a tight budget with max-min fairness and reports the shortfall", () => {
    // Risks: README 0.25, util 2, test 2, auth 9 => 13.25 total.
    const report = allocateDiffRiskBudget([AUTH, UTIL, TEST, README], 6.25);
    const allocated = Object.fromEntries(report.files.map((f) => [f.path, f.allocated]));

    expect(allocated).toEqual({
      "README.md": 0.25,
      "src/util.ts": 2,
      "tests/a.test.ts": 2,
      "src/auth/login.ts": 2,
    });
    expect(report.withinBudget).toBe(false);
    expect(report.allocated).toBe(6.25);
    expect(report.unallocated).toBe(0);
    expect(report.overBudget.map((f) => [f.path, f.shortfall])).toEqual([["src/auth/login.ts", 7]]);
  });

  it("splits the remainder evenly once low-risk files are covered", () => {
    const report = allocateDiffRiskBudget([AUTH, README, { ...AUTH, path: "src/auth/token.ts" }], 4.25);

    expect(report.files.map((f) => [f.path, f.allocated, f.shortfall])).toEqual([
      ["src/auth/login.ts", 2, 7],
      ["src/auth/token.ts", 2, 7],
      ["README.md", 0.25, 0],
    ]);
    expect(report.overBudget.map((f) => f.path)).toEqual(["src/auth/login.ts", "src/auth/token.ts"]);
  });

  it("caps each file at perFileCap and leaves the rest unallocated", () => {
    const report = allocateDiffRiskBudget([AUTH, UTIL], { total: 20, perFileCap: 5 });

    expect(report.files.map((f) => [f.path, f.allocated, f.overBudget])).toEqual([
      ["src/auth/login.ts", 5, true],
      ["src/util.ts", 2, false],
    ]);
    expect(report.allocated).toBe(7);
    expect(report.unallocated).toBe(13);
  });

  it("recommends mitigations based on what drives a file's risk", () => {
    const report = allocateDiffRiskBudget(
      [
        { ...AUTH, coverageDelta: -2 },
        { path: "src/big.ts", additions: 300, deletions: 100 },
        UTIL,
      ],
      0,
    );
    const mitigations = Object.fromEntries(report.files.map((f) => [f.path, f.mitigations]));

    expect(mitigations).toEqual({
      "src/auth/login.ts": ["require-owner-review", "add-tests"],
      "src/big.ts": ["split-change"],
      "src/util.ts": ["add-reviewer"],
    });
  });

  it("orders over-budget files by shortfall then path", () => {
    const report = allocateDiffRiskBudget(
      [{ ...UTIL, path: "src/z.ts" }, AUTH, { ...UTIL, path: "src/a.ts" }],
      0,
    );

    expect(report.overBudget.map((f) => f.path)).toEqual(["src/auth/login.ts", "src/a.ts", "src/z.ts"]);
  });

  it("returns an empty, within-budget report for an empty diff", () => {
    expect(allocateDiffRiskBudget([], 10)).toEqual({
      budget: 10,
      totalRisk: 0,
      allocated: 0,
      unallocated: 10,
      withinBudget: true,
      files: [],
      overBudget: [],
    });
  });

  it("is deterministic and does not mutate its input", () => {
    const diff = [AUTH, UTIL, TEST, README];
    const snapshot = structuredClone(diff);
    const first = allocateDiffRiskBudget(diff, 5);
    const reversed = allocateDiffRiskBudget([...diff].reverse(), 5);

    expect(diff).toEqual(snapshot);
    expect(reversed).toEqual(first);
  });

  it("rejects invalid budgets and diff entries", () => {
    expect(() => allocateDiffRiskBudget([UTIL], -1)).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([UTIL], Infinity)).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([UTIL], { total: 5, perFileCap: 0 })).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([UTIL, UTIL], 5)).toThrow(/duplicate path/);
    expect(() => allocateDiffRiskBudget([{ ...UTIL, path: "" }], 5)).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([{ ...UTIL, additions: 1.5 }], 5)).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([{ ...UTIL, deletions: -1 }], 5)).toThrow(RangeError);
    expect(() => allocateDiffRiskBudget([{ ...UTIL, coverageDelta: NaN }], 5)).toThrow(RangeError);
  });
});

describe("buildDiffRiskBudgetAllocator", () => {
  it("applies custom sensitivity rules and default weight", () => {
    const allocate = buildDiffRiskBudgetAllocator({
      sensitivityRules: [{ pattern: /^kernel\//g, weight: 4, label: "kernel" }],
      defaultSensitivity: 2,
    });
    const diff = [{ ...UTIL, path: "kernel/sched.c" }, { ...UTIL, path: "kernel/mm.c" }, UTIL];
    const report = allocate(diff, 100);

    expect(report.files.map((f) => [f.path, f.sensitivityLabel, f.risk])).toEqual([
      ["kernel/mm.c", "kernel", 8],
      ["kernel/sched.c", "kernel", 8],
      ["src/util.ts", "default", 4],
    ]);
  });

  it("honours coverage, large-diff and owner-review thresholds", () => {
    const allocate = buildDiffRiskBudgetAllocator({
      coverageWeight: 0.1,
      largeDiffLines: 2,
      ownerReviewSensitivity: 1,
    });
    const [file] = allocate([{ ...UTIL, coverageDelta: -5 }], 0).files;

    expect(file.coverageFactor).toBe(1.5);
    expect(file.mitigations).toEqual(["require-owner-review", "add-tests", "split-change"]);
  });

  it("rejects invalid options", () => {
    expect(() => buildDiffRiskBudgetAllocator({ coverageWeight: -1 })).toThrow(RangeError);
    expect(() => buildDiffRiskBudgetAllocator({ largeDiffLines: 1.5 })).toThrow(RangeError);
    expect(() =>
      buildDiffRiskBudgetAllocator({ sensitivityRules: [{ pattern: /x/, weight: -1, label: "x" }] }),
    ).toThrow(RangeError);
  });
});
