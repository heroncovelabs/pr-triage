import { describe, expect, it } from "vitest";
import {
  buildDiffSizeBudgetEnforcerTool,
  enforceDiffSizeBudget,
  type FileDiff,
} from "../src/diff_size_budget_enforcer.js";

const diff = (path: string, additions: number, deletions = 0): FileDiff => ({ path, additions, deletions });

describe("enforceDiffSizeBudget", () => {
  it("passes a PR within both budgets", () => {
    expect(enforceDiffSizeBudget([diff("src/b.ts", 10, 5), diff("src/a.ts", 3)], { maxChangedLines: 100, maxChangedFiles: 5 }))
      .toEqual({
        verdict: "pass",
        totals: { changedFiles: 2, additions: 13, deletions: 5, changedLines: 18 },
        budget: { maxChangedLines: 100, maxChangedFiles: 5 },
        violations: [],
        files: [diff("src/a.ts", 3), diff("src/b.ts", 10, 5)],
        summary: "Within budget: 18 changed lines in 2 files",
      });
  });

  it("passes when totals exactly equal the limits", () => {
    const result = enforceDiffSizeBudget([diff("a.ts", 6, 4), diff("b.ts", 0, 0)], { maxChangedLines: 10, maxChangedFiles: 2 });
    expect(result.verdict).toBe("pass");
    expect(result.violations).toEqual([]);
  });

  it("flags changed lines over budget", () => {
    const result = enforceDiffSizeBudget([diff("src/a.ts", 8, 3)], { maxChangedLines: 10, maxChangedFiles: 5 });
    expect(result.verdict).toBe("over_budget");
    expect(result.violations).toEqual([{ metric: "changed_lines", actual: 11, limit: 10, excess: 1 }]);
    expect(result.summary).toBe("Over budget: 11 changed lines exceeds budget of 10 by 1");
  });

  it("flags changed files over budget", () => {
    const result = enforceDiffSizeBudget([diff("a.ts", 1), diff("b.ts", 1), diff("c.ts", 1)], { maxChangedFiles: 2 });
    expect(result.verdict).toBe("over_budget");
    expect(result.violations).toEqual([{ metric: "changed_files", actual: 3, limit: 2, excess: 1 }]);
    expect(result.summary).toBe("Over budget: 3 changed files exceeds budget of 2 by 1");
  });

  it("reports both violations in a fixed order", () => {
    const result = enforceDiffSizeBudget([diff("a.ts", 50), diff("b.ts", 0, 60)], { maxChangedLines: 100, maxChangedFiles: 1 });
    expect(result.violations.map((v) => v.metric)).toEqual(["changed_lines", "changed_files"]);
    expect(result.summary).toBe(
      "Over budget: 110 changed lines exceeds budget of 100 by 10; 2 changed files exceeds budget of 1 by 1",
    );
  });

  it("treats omitted limits as unbounded", () => {
    const result = enforceDiffSizeBudget([diff("a.ts", 100000)], {});
    expect(result.verdict).toBe("pass");
    expect(result.budget).toEqual({ maxChangedLines: null, maxChangedFiles: null });
  });

  it("passes an empty diff, even against zero budgets", () => {
    expect(enforceDiffSizeBudget([], { maxChangedLines: 0, maxChangedFiles: 0 })).toMatchObject({
      verdict: "pass",
      totals: { changedFiles: 0, additions: 0, deletions: 0, changedLines: 0 },
      files: [],
      summary: "Within budget: 0 changed lines in 0 files",
    });
  });

  it("uses singular wording for counts of one", () => {
    expect(enforceDiffSizeBudget([diff("a.ts", 1)], {}).summary).toBe("Within budget: 1 changed line in 1 file");
    expect(enforceDiffSizeBudget([diff("a.ts", 1)], { maxChangedLines: 0 }).summary).toBe(
      "Over budget: 1 changed line exceeds budget of 0 by 1",
    );
  });

  it("merges duplicate and equivalent paths before counting files", () => {
    const result = enforceDiffSizeBudget(
      [diff("src/a.ts", 2, 1), diff("./src/a.ts", 3), diff("src\\a.ts", 0, 4), diff(" src/b.ts ", 1)],
      { maxChangedFiles: 2 },
    );
    expect(result.verdict).toBe("pass");
    expect(result.files).toEqual([diff("src/a.ts", 5, 5), diff("src/b.ts", 1)]);
    expect(result.totals.changedLines).toBe(11);
  });

  it("is deterministic regardless of input order and does not mutate input", () => {
    const input = [diff("z.ts", 1), diff("a.ts", 2), diff("m.ts", 3), diff("a.ts", 1)];
    const snapshot = JSON.parse(JSON.stringify(input));
    const budget = { maxChangedLines: 5, maxChangedFiles: 2 };
    const forward = enforceDiffSizeBudget(input, budget);
    const reversed = enforceDiffSizeBudget([...input].reverse(), budget);
    expect(reversed).toEqual(forward);
    expect(forward.files.map((f) => f.path)).toEqual(["a.ts", "m.ts", "z.ts"]);
    expect(input).toEqual(snapshot);
  });

  it("rejects empty paths", () => {
    expect(() => enforceDiffSizeBudget([diff("  ", 1)], {})).toThrow("Invalid file diff: path is empty");
  });

  it.each([
    [-1, 0, "additions"],
    [1.5, 0, "additions"],
    [0, Number.NaN, "deletions"],
  ])("rejects invalid line counts (%s, %s)", (additions, deletions, field) => {
    expect(() => enforceDiffSizeBudget([diff("a.ts", additions, deletions)], {})).toThrow(
      `Invalid ${field} count for a.ts`,
    );
  });

  it.each([
    [{ maxChangedLines: -1 }, "maxChangedLines"],
    [{ maxChangedFiles: 2.5 }, "maxChangedFiles"],
    [{ maxChangedLines: Number.POSITIVE_INFINITY }, "maxChangedLines"],
  ])("rejects invalid budget %j", (budget, field) => {
    expect(() => enforceDiffSizeBudget([], budget)).toThrow(`Invalid budget ${field}`);
  });
});

describe("buildDiffSizeBudgetEnforcerTool", () => {
  it("describes the tool with a stable name and input schema", () => {
    const tool = buildDiffSizeBudgetEnforcerTool();
    expect(tool.name).toBe("diff_size_budget_enforcer");
    expect(tool.description).toContain("over_budget");
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["diffs", "budget"] });
    expect(buildDiffSizeBudgetEnforcerTool().inputSchema).toEqual(tool.inputSchema);
  });

  it("runs the enforcer with the same result as the direct call", () => {
    const diffs = [diff("src/a.ts", 300, 150), diff("src/b.ts", 10)];
    const budget = { maxChangedLines: 400, maxChangedFiles: 10 };
    const result = buildDiffSizeBudgetEnforcerTool().run({ diffs, budget });
    expect(result).toEqual(enforceDiffSizeBudget(diffs, budget));
    expect(result.verdict).toBe("over_budget");
    expect(result.violations).toEqual([{ metric: "changed_lines", actual: 460, limit: 400, excess: 60 }]);
  });
});
