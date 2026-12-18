import { describe, expect, it } from "vitest";
import { summarizeRunComparison } from "../src/summary.js";

describe("summarizeRunComparison", () => {
  it("classifies new, resolved and persistent failures", () => {
    const result = summarizeRunComparison(
      ["tests/a.test.ts::a", "tests/b.test.ts::b"],
      ["tests/b.test.ts::b", "tests/c.test.ts::c"],
    );
    expect(result).toEqual({
      newlyIntroduced: ["tests/c.test.ts::c"],
      resolved: ["tests/a.test.ts::a"],
      persistent: ["tests/b.test.ts::b"],
      headline: "1 new failure, 1 resolved, 1 persistent",
    });
  });

  it("sorts every list by code units regardless of input order", () => {
    const result = summarizeRunComparison(
      ["z", "B", "m", "a"],
      ["y", "a", "Z", "m", "b"],
    );
    expect(result.newlyIntroduced).toEqual(["Z", "b", "y"]);
    expect(result.resolved).toEqual(["B", "z"]);
    expect(result.persistent).toEqual(["a", "m"]);
  });

  it("produces identical output for permuted inputs", () => {
    const base = ["t3", "t1", "t2"];
    const head = ["t4", "t2", "t5"];
    const first = summarizeRunComparison(base, head);
    const second = summarizeRunComparison([...base].reverse(), [...head].reverse());
    expect(second).toEqual(first);
  });

  it("collapses duplicate ids within a run", () => {
    const result = summarizeRunComparison(["a", "a", "b"], ["b", "b", "c", "c"]);
    expect(result.newlyIntroduced).toEqual(["c"]);
    expect(result.resolved).toEqual(["a"]);
    expect(result.persistent).toEqual(["b"]);
  });

  it("reports a clean comparison when neither run failed", () => {
    expect(summarizeRunComparison([], [])).toEqual({
      newlyIntroduced: [],
      resolved: [],
      persistent: [],
      headline: "No failures in base or head",
    });
  });

  it("treats every head failure as new when base was clean", () => {
    const result = summarizeRunComparison([], ["b", "a"]);
    expect(result.newlyIntroduced).toEqual(["a", "b"]);
    expect(result.resolved).toEqual([]);
    expect(result.persistent).toEqual([]);
    expect(result.headline).toBe("2 new failures, 0 resolved, 0 persistent");
  });

  it("treats every base failure as resolved when head is clean", () => {
    const result = summarizeRunComparison(["b", "a"], []);
    expect(result.newlyIntroduced).toEqual([]);
    expect(result.resolved).toEqual(["a", "b"]);
    expect(result.persistent).toEqual([]);
    expect(result.headline).toBe("0 new failures, 2 resolved, 0 persistent");
  });

  it("marks all failures persistent when both runs fail identically", () => {
    const result = summarizeRunComparison(["a", "b"], ["b", "a"]);
    expect(result.persistent).toEqual(["a", "b"]);
    expect(result.headline).toBe("0 new failures, 0 resolved, 2 persistent");
  });

  it("matches ids exactly without trimming or case folding", () => {
    const result = summarizeRunComparison(["Test", "x "], ["test", "x"]);
    expect(result.newlyIntroduced).toEqual(["test", "x"]);
    expect(result.resolved).toEqual(["Test", "x "]);
    expect(result.persistent).toEqual([]);
  });

  it("keeps the headline on a single line", () => {
    const result = summarizeRunComparison(["a\nb"], ["c\nd"]);
    expect(result.headline).not.toContain("\n");
  });

  it("does not mutate its inputs", () => {
    const base = Object.freeze(["b", "a"]);
    const head = Object.freeze(["c", "a"]);
    summarizeRunComparison(base, head);
    expect(base).toEqual(["b", "a"]);
    expect(head).toEqual(["c", "a"]);
  });
});
