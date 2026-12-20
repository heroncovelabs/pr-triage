import { describe, expect, it } from "vitest";
import {
  scoreChecklist,
  type ChecklistItem,
  type GateScore,
} from "../src/partner_integration_pr_checklist.js";

describe("scoreChecklist", () => {
  it("passes with the full score when every item passes", () => {
    const items: ChecklistItem[] = [
      { id: "owners", passed: true, weight: 2 },
      { id: "api-contract", passed: true, weight: 3 },
      { id: "regression-tests", passed: true, weight: 5 },
    ];
    const result = scoreChecklist(items, 10);
    expect(result).toEqual({
      score: 10,
      maxScore: 10,
      passed: true,
      items: [
        { id: "api-contract", passed: true, weight: 3 },
        { id: "owners", passed: true, weight: 2 },
        { id: "regression-tests", passed: true, weight: 5 },
      ],
    });
  });

  it("sums only passed weights for a partial pass and reports the total weight", () => {
    const items: ChecklistItem[] = [
      { id: "regression-tests", passed: true, weight: 4 },
      { id: "owners", passed: false, weight: 2 },
      { id: "rollback-plan", passed: true, weight: 1 },
      { id: "api-contract", passed: false, weight: 3 },
    ];
    const result = scoreChecklist(items, 5);
    expect(result.score).toBe(5);
    expect(result.maxScore).toBe(10);
    expect(result.passed).toBe(true);
  });

  it("fails when the passed weights stay below minScore", () => {
    const items: ChecklistItem[] = [
      { id: "regression-tests", passed: true, weight: 4 },
      { id: "owners", passed: false, weight: 6 },
    ];
    const result = scoreChecklist(items, 5);
    expect(result.score).toBe(4);
    expect(result.maxScore).toBe(10);
    expect(result.passed).toBe(false);
  });

  it("treats score equal to minScore as passing (boundary)", () => {
    const items: ChecklistItem[] = [
      { id: "a", passed: true, weight: 3 },
      { id: "b", passed: false, weight: 7 },
    ];
    expect(scoreChecklist(items, 3).passed).toBe(true);
    expect(scoreChecklist(items, 3.000001).passed).toBe(false);
    expect(scoreChecklist(items, 0).passed).toBe(true);
  });

  it("passes the zero-weight checklist at the zero threshold", () => {
    const items: ChecklistItem[] = [{ id: "nit", passed: false, weight: 0 }];
    const result: GateScore = scoreChecklist(items, 0);
    expect(result).toEqual({
      score: 0,
      maxScore: 0,
      passed: true,
      items: [{ id: "nit", passed: false, weight: 0 }],
    });
  });

  it("sorts items by id without mutating the input array", () => {
    const items: ChecklistItem[] = [
      { id: "zeta", passed: true, weight: 1 },
      { id: "Alpha", passed: false, weight: 2 },
      { id: "beta", passed: true, weight: 3 },
      { id: "alpha", passed: true, weight: 4 },
    ];
    const snapshot = items.map((item) => ({ ...item }));
    const result = scoreChecklist(items, 1);
    expect(result.items.map((item) => item.id)).toEqual(["Alpha", "alpha", "beta", "zeta"]);
    expect(items).toEqual(snapshot);
  });

  it("rejects duplicate ids", () => {
    const items: ChecklistItem[] = [
      { id: "owners", passed: true, weight: 1 },
      { id: "owners", passed: false, weight: 2 },
    ];
    expect(() => scoreChecklist(items, 1)).toThrow(/duplicate/i);
    expect(() => scoreChecklist(items, 1)).toThrow(/owners/);
  });

  it("rejects negative or non-finite weights", () => {
    expect(() =>
      scoreChecklist([{ id: "bad", passed: true, weight: -1 }], 0),
    ).toThrow(/weight/);
    expect(() =>
      scoreChecklist([{ id: "bad", passed: true, weight: Number.NaN }], 0),
    ).toThrow(/weight/);
  });

  it("handles empty input", () => {
    const result = scoreChecklist([], 0);
    expect(result).toEqual({ score: 0, maxScore: 0, passed: true, items: [] });
    const failing = scoreChecklist([], 1);
    expect(failing).toEqual({ score: 0, maxScore: 0, passed: false, items: [] });
  });

  it("is deterministic across repeated calls", () => {
    const items: ChecklistItem[] = [
      { id: "c", passed: true, weight: 0.1 },
      { id: "a", passed: false, weight: 0.2 },
      { id: "b", passed: true, weight: 0.3 },
    ];
    const first = scoreChecklist(items, 0.4);
    const second = scoreChecklist(items, 0.4);
    expect(second).toEqual(first);
    expect(first.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(first.score).toBeCloseTo(0.4, 10);
    expect(first.maxScore).toBeCloseTo(0.6, 10);
    expect(first.passed).toBe(true);
  });
});
