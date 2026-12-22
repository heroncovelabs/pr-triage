import { describe, expect, it } from "vitest";
import {
  scoreMinimalism,
  type PrDiffPolicy,
  type PrDiffStat,
} from "../src/maintainer_pr_minimalism_scorer.js";

const policy: PrDiffPolicy = { maxFiles: 5, maxLines: 100 };
const stat = (filesChanged: number, linesAdded: number, linesRemoved = 0): PrDiffStat => ({
  filesChanged,
  linesAdded,
  linesRemoved,
});

describe("scoreMinimalism", () => {
  it("gives a full score to a PR within both budgets", () => {
    expect(scoreMinimalism(stat(2, 30, 10), policy)).toEqual({
      totalLines: 40,
      filesWithinBudget: true,
      linesWithinBudget: true,
      score: 100,
    });
  });

  it("deducts 25 when only the file budget is breached", () => {
    expect(scoreMinimalism(stat(6, 10, 5), policy)).toEqual({
      totalLines: 15,
      filesWithinBudget: false,
      linesWithinBudget: true,
      score: 75,
    });
  });

  it("deducts 25 when only the line budget is breached, counting additions and removals", () => {
    expect(scoreMinimalism(stat(1, 60, 41), policy)).toEqual({
      totalLines: 101,
      filesWithinBudget: true,
      linesWithinBudget: false,
      score: 75,
    });
  });

  it("deducts 25 per budget when both are breached", () => {
    expect(scoreMinimalism(stat(9, 500, 200), policy)).toEqual({
      totalLines: 700,
      filesWithinBudget: false,
      linesWithinBudget: false,
      score: 50,
    });
  });

  it("caps the penalty per budget so extreme breaches keep the score clamped at or above 0", () => {
    const result = scoreMinimalism(stat(Number.MAX_SAFE_INTEGER, 1_000_000, 1_000_000), { maxFiles: 0, maxLines: 0 });
    expect(result.score).toBe(50);
    expect(result.score).toBeGreaterThanOrEqual(0);
  });

  it("treats counts exactly at the budget as within budget", () => {
    expect(scoreMinimalism(stat(5, 60, 40), policy)).toEqual({
      totalLines: 100,
      filesWithinBudget: true,
      linesWithinBudget: true,
      score: 100,
    });
    expect(scoreMinimalism(stat(0, 0), { maxFiles: 0, maxLines: 0 }).score).toBe(100);
  });

  it("breaches each budget one past the boundary", () => {
    expect(scoreMinimalism(stat(6, 60, 41), policy)).toMatchObject({
      filesWithinBudget: false,
      linesWithinBudget: false,
      score: 50,
    });
  });

  it("is deterministic for identical inputs", () => {
    expect(scoreMinimalism(stat(3, 70, 50), policy)).toEqual(scoreMinimalism(stat(3, 70, 50), policy));
  });

  it("rejects negative or non-integer stat counts", () => {
    expect(() => scoreMinimalism(stat(-1, 0), policy)).toThrow("Invalid filesChanged");
    expect(() => scoreMinimalism(stat(1, 1.5), policy)).toThrow("Invalid linesAdded");
    expect(() => scoreMinimalism(stat(1, 1, Number.NaN), policy)).toThrow("Invalid linesRemoved");
  });

  it("rejects negative or non-integer policy limits", () => {
    expect(() => scoreMinimalism(stat(1, 1), { maxFiles: -1, maxLines: 10 })).toThrow("Invalid maxFiles");
    expect(() => scoreMinimalism(stat(1, 1), { maxFiles: 1, maxLines: Infinity })).toThrow("Invalid maxLines");
  });
});
