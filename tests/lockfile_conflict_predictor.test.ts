import { describe, expect, it } from "vitest";
import { predictLockfileConflicts, type LockfileChange } from "../src/lockfile_conflict_predictor.js";

function change(name: string, from: string | null, to: string | null): LockfileChange {
  return { name, from, to };
}

describe("predictLockfileConflicts", () => {
  it("predicts no conflicts for empty change sets", () => {
    expect(predictLockfileConflicts([], [])).toEqual({ conflicts: [], identical: [], confidence: 0 });
  });

  it("predicts no conflicts when the sides touch disjoint packages", () => {
    const prediction = predictLockfileConflicts([change("react", "^18.0.0", "^18.2.0")], [change("vite", "^4.0.0", "^5.0.0")]);
    expect(prediction.conflicts).toEqual([]);
    expect(prediction.confidence).toBe(0);
  });

  it("flags diverging target ranges for the same package", () => {
    const prediction = predictLockfileConflicts(
      [change("lodash", "^4.17.0", "^4.17.21")],
      [change("lodash", "^4.17.0", "^4.18.0")],
    );
    expect(prediction.conflicts).toEqual([
      {
        name: "lodash",
        kind: "range-divergence",
        a: { from: "^4.17.0", to: "^4.17.21" },
        b: { from: "^4.17.0", to: "^4.18.0" },
        confidence: 0.9,
        reason: "Sides resolve different ranges: A ^4.17.0 -> ^4.17.21, B ^4.17.0 -> ^4.18.0.",
      },
    ]);
    expect(prediction.confidence).toBe(0.9);
  });

  it("flags both sides adding the same package with different ranges", () => {
    const [conflict] = predictLockfileConflicts([change("zod", null, "^3.22.0")], [change("zod", null, "^3.23.0")]).conflicts;
    expect(conflict.kind).toBe("range-divergence");
    expect(conflict.reason).toBe("Sides resolve different ranges: A (absent) -> ^3.22.0, B (absent) -> ^3.23.0.");
  });

  it("flags a removal racing an update on either side", () => {
    const removeA = predictLockfileConflicts([change("left-pad", "^1.0.0", null)], [change("left-pad", "^1.0.0", "^1.3.0")]);
    expect(removeA.conflicts[0]).toMatchObject({
      kind: "remove-vs-modify",
      confidence: 0.95,
      reason: "Side A removes the package while the other side keeps it.",
    });
    const removeB = predictLockfileConflicts([change("left-pad", "^1.0.0", "^1.3.0")], [change("left-pad", "^1.0.0", null)]);
    expect(removeB.conflicts[0].reason).toBe("Side B removes the package while the other side keeps it.");
  });

  it("flags the same target range reached from different bases as a weaker signal", () => {
    const prediction = predictLockfileConflicts([change("chalk", "^4.0.0", "^5.3.0")], [change("chalk", "^5.0.0", "^5.3.0")]);
    expect(prediction.conflicts[0]).toMatchObject({ kind: "base-mismatch", confidence: 0.5 });
    expect(prediction.confidence).toBe(0.5);
  });

  it("treats identical deltas, including identical removals, as clean overlaps", () => {
    const prediction = predictLockfileConflicts(
      [change("chalk", "^5.0.0", "^5.3.0"), change("request", "^2.88.0", null)],
      [change("request", "^2.88.0", null), change("chalk", "^5.0.0", "^5.3.0")],
    );
    expect(prediction).toEqual({ conflicts: [], identical: ["chalk", "request"], confidence: 0 });
  });

  it("combines per-package confidences as independent odds", () => {
    const prediction = predictLockfileConflicts(
      [change("a", "1", "2"), change("b", "1", null)],
      [change("a", "1", "3"), change("b", "1", "2")],
    );
    // 1 - (1 - 0.9) * (1 - 0.95) = 0.995
    expect(prediction.confidence).toBe(0.995);
  });

  it("sorts conflicts by package name regardless of input order", () => {
    const a = [change("zeta", "1", "2"), change("alpha", "1", "2"), change("mid", "1", "2")];
    const b = [change("mid", "1", "3"), change("zeta", "1", "3"), change("alpha", "1", "3")];
    expect(predictLockfileConflicts(a, b).conflicts.map((c) => c.name)).toEqual(["alpha", "mid", "zeta"]);
    expect(predictLockfileConflicts([...a].reverse(), [...b].reverse())).toEqual(predictLockfileConflicts(a, b));
  });

  it("is symmetric in which packages and kinds it reports", () => {
    const a = [change("x", "1", "2"), change("y", "1", null), change("z", "1", "2")];
    const b = [change("x", "1", "3"), change("y", "1", "2"), change("z", "0", "2")];
    const forward = predictLockfileConflicts(a, b);
    const backward = predictLockfileConflicts(b, a);
    expect(backward.conflicts.map((c) => [c.name, c.kind])).toEqual(forward.conflicts.map((c) => [c.name, c.kind]));
    expect(backward.confidence).toBe(forward.confidence);
  });

  it("collapses repeated entries for a package into a single delta", () => {
    const prediction = predictLockfileConflicts(
      [change("ts", "^5.0.0", "^5.2.0"), change("ts", "^5.2.0", "^5.4.0")],
      [change("ts", "^5.0.0", "^5.4.0")],
    );
    expect(prediction.conflicts).toEqual([]);
    expect(prediction.identical).toEqual(["ts"]);
  });

  it("ignores no-op deltas, including changes that revert themselves", () => {
    const prediction = predictLockfileConflicts(
      [change("noop", "^1.0.0", "^1.0.0"), change("revert", "^1.0.0", "^2.0.0"), change("revert", "^2.0.0", "^1.0.0")],
      [change("noop", "^1.0.0", "^2.0.0"), change("revert", "^1.0.0", "^3.0.0")],
    );
    expect(prediction).toEqual({ conflicts: [], identical: [], confidence: 0 });
  });

  it("trims names and ranges, treats blank ranges as absent and skips unnamed entries", () => {
    const prediction = predictLockfileConflicts(
      [change(" pkg ", " ^1.0.0 ", "  "), change("   ", "1", "2")],
      [change("pkg", "^1.0.0", "^1.1.0"), change("", "1", "3")],
    );
    expect(prediction.conflicts).toHaveLength(1);
    expect(prediction.conflicts[0]).toMatchObject({
      name: "pkg",
      kind: "remove-vs-modify",
      a: { from: "^1.0.0", to: null },
    });
  });

  it("does not mutate its inputs", () => {
    const a = [change("b", "1", "2"), change("a", "1", "2")];
    const b = [change("a", "1", "3")];
    const snapshot = JSON.stringify([a, b]);
    predictLockfileConflicts(a, b);
    expect(JSON.stringify([a, b])).toBe(snapshot);
  });
});
