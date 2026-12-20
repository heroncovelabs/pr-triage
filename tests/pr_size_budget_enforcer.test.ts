import { describe, expect, it } from "vitest";
import { enforcePrSizeBudget, type PrSizeBudget } from "../src/pr_size_budget_enforcer.js";

const budget: PrSizeBudget = {
  warnChangedLines: 200,
  maxChangedLines: 500,
  warnChangedFiles: 10,
  maxChangedFiles: 20,
};

describe("enforcePrSizeBudget", () => {
  it("passes a PR within every limit", () => {
    const [result] = enforcePrSizeBudget([{ number: 1, additions: 50, deletions: 30, changedFiles: 4 }], budget);
    expect(result).toEqual({
      number: 1,
      verdict: "pass",
      changedLines: 80,
      changedFiles: 4,
      overages: [],
      summary: "PR #1 within budget: 80 changed lines in 4 files",
    });
  });

  it("treats values exactly at a limit as within it", () => {
    const [result] = enforcePrSizeBudget([{ number: 2, additions: 300, deletions: 200, changedFiles: 20 }], budget);
    expect(result.verdict).toBe("warn");
    expect(result.overages.every((o) => o.level === "warn")).toBe(true);

    const [atWarn] = enforcePrSizeBudget([{ number: 3, additions: 200, deletions: 0, changedFiles: 10 }], budget);
    expect(atWarn.verdict).toBe("pass");
  });

  it("warns when a metric exceeds only its warn limit", () => {
    const [result] = enforcePrSizeBudget([{ number: 4, additions: 150, deletions: 100, changedFiles: 3 }], budget);
    expect(result.verdict).toBe("warn");
    expect(result.overages).toEqual([
      { metric: "changed_lines", level: "warn", actual: 250, limit: 200, overage: 50 },
    ]);
    expect(result.summary).toBe("PR #4 warn: changed lines 250 exceeds warn limit 200 by 50");
  });

  it("blocks when any metric exceeds its block limit, reporting overage against that limit", () => {
    const [result] = enforcePrSizeBudget([{ number: 5, additions: 100, deletions: 50, changedFiles: 25 }], budget);
    expect(result.verdict).toBe("block");
    expect(result.overages).toEqual([
      { metric: "changed_files", level: "block", actual: 25, limit: 20, overage: 5 },
    ]);
  });

  it("orders overages lines first, then files, and blocks when mixed with a warning", () => {
    const [result] = enforcePrSizeBudget([{ number: 6, additions: 400, deletions: 200, changedFiles: 12 }], budget);
    expect(result.verdict).toBe("block");
    expect(result.overages.map((o) => [o.metric, o.level, o.overage])).toEqual([
      ["changed_lines", "block", 100],
      ["changed_files", "warn", 2],
    ]);
    expect(result.summary).toBe(
      "PR #6 block: changed lines 600 exceeds block limit 500 by 100; changed files 12 exceeds warn limit 10 by 2",
    );
  });

  it("sorts verdicts by PR number regardless of input order and does not mutate input", () => {
    const prs = [
      { number: 30, additions: 1, deletions: 0, changedFiles: 1 },
      { number: 7, additions: 1, deletions: 0, changedFiles: 1 },
      { number: 12, additions: 1, deletions: 0, changedFiles: 1 },
    ];
    const snapshot = JSON.parse(JSON.stringify(prs));
    const first = enforcePrSizeBudget(prs, budget);
    expect(first.map((r) => r.number)).toEqual([7, 12, 30]);
    expect(prs).toEqual(snapshot);
    expect(enforcePrSizeBudget([...prs].reverse(), budget)).toEqual(first);
  });

  it("returns an empty list for no pull requests", () => {
    expect(enforcePrSizeBudget([], budget)).toEqual([]);
  });

  it("passes everything when the budget has no limits", () => {
    const [result] = enforcePrSizeBudget([{ number: 8, additions: 1e6, deletions: 1e6, changedFiles: 5000 }], {});
    expect(result.verdict).toBe("pass");
  });

  it("supports block-only and warn-only budgets", () => {
    const pr = { number: 9, additions: 10, deletions: 0, changedFiles: 2 };
    expect(enforcePrSizeBudget([pr], { maxChangedLines: 5 })[0].verdict).toBe("block");
    expect(enforcePrSizeBudget([pr], { warnChangedFiles: 1 })[0].verdict).toBe("warn");
  });

  it("handles zero limits and empty PRs", () => {
    const results = enforcePrSizeBudget(
      [
        { number: 10, additions: 0, deletions: 0, changedFiles: 0 },
        { number: 11, additions: 0, deletions: 1, changedFiles: 1 },
      ],
      { maxChangedLines: 0, maxChangedFiles: 0 },
    );
    expect(results.map((r) => r.verdict)).toEqual(["pass", "block"]);
    expect(results[1].overages).toHaveLength(2);
  });

  it("rejects invalid budgets", () => {
    const pr = [{ number: 1, additions: 0, deletions: 0, changedFiles: 0 }];
    expect(() => enforcePrSizeBudget(pr, { maxChangedLines: -1 })).toThrow(/maxChangedLines/);
    expect(() => enforcePrSizeBudget(pr, { warnChangedFiles: 1.5 })).toThrow(/warnChangedFiles/);
    expect(() => enforcePrSizeBudget(pr, { warnChangedLines: 10, maxChangedLines: 5 })).toThrow(/exceeds/);
  });

  it("rejects invalid pull requests", () => {
    expect(() => enforcePrSizeBudget([{ number: 0, additions: 0, deletions: 0, changedFiles: 0 }], budget)).toThrow(
      /PR number/,
    );
    expect(() =>
      enforcePrSizeBudget(
        [
          { number: 1, additions: 0, deletions: 0, changedFiles: 0 },
          { number: 1, additions: 1, deletions: 0, changedFiles: 1 },
        ],
        budget,
      ),
    ).toThrow(/Duplicate PR number: #1/);
    expect(() => enforcePrSizeBudget([{ number: 2, additions: -1, deletions: 0, changedFiles: 0 }], budget)).toThrow(
      /additions for PR #2/,
    );
    expect(() => enforcePrSizeBudget([{ number: 3, additions: 0, deletions: NaN, changedFiles: 0 }], budget)).toThrow(
      /deletions/,
    );
    expect(() => enforcePrSizeBudget([{ number: 4, additions: 0, deletions: 0, changedFiles: 2.5 }], budget)).toThrow(
      /changedFiles/,
    );
  });
});
