import { describe, expect, it } from "vitest";
import {
  forecastCherryPickConflicts,
  type CherryPickCommit,
  type TargetChange,
} from "../src/cherry_pick_conflict_forecaster.js";

function commit(...changes: Array<[string, ...Array<[number, number]>]>): CherryPickCommit {
  return {
    sha: "abc123",
    changes: changes.map(([path, ...ranges]) => ({ path, ranges: ranges.map(([start, end]) => ({ start, end })) })),
  };
}

function target(id: string, path: string, ...ranges: Array<[number, number]>): TargetChange {
  return { id, path, ranges: ranges.map(([start, end]) => ({ start, end })) };
}

describe("forecastCherryPickConflicts", () => {
  it("reports a clean forecast when the target branch has no changes", () => {
    expect(forecastCherryPickConflicts(commit(["src/a.ts", [1, 5]]), [])).toEqual([
      { commit: "abc123", path: "src/a.ts", status: "clean", overlaps: [], conflictingChanges: [] },
    ]);
  });

  it("flags intersecting ranges as a conflict with the overlap", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["src/a.ts", [10, 20]]), [target("t1", "src/a.ts", [15, 30])]);
    expect(forecast.status).toBe("conflict");
    expect(forecast.overlaps).toEqual([{ start: 15, end: 20 }]);
    expect(forecast.conflictingChanges).toEqual(["t1"]);
  });

  it("treats a shared single boundary line as a conflict", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts", [1, 5]]), [target("t1", "a.ts", [5, 9])]);
    expect(forecast.status).toBe("conflict");
    expect(forecast.overlaps).toEqual([{ start: 5, end: 5 }]);
  });

  it("flags abutting ranges as adjacent without overlaps", () => {
    const [before] = forecastCherryPickConflicts(commit(["a.ts", [10, 20]]), [target("t1", "a.ts", [21, 25])]);
    const [after] = forecastCherryPickConflicts(commit(["a.ts", [10, 20]]), [target("t2", "a.ts", [3, 9])]);
    expect(before).toMatchObject({ status: "adjacent", overlaps: [], conflictingChanges: ["t1"] });
    expect(after).toMatchObject({ status: "adjacent", overlaps: [], conflictingChanges: ["t2"] });
  });

  it("reports clean when ranges are separated by at least one line", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts", [10, 20]]), [target("t1", "a.ts", [22, 30], [1, 8])]);
    expect(forecast).toMatchObject({ status: "clean", overlaps: [], conflictingChanges: [] });
  });

  it("ignores target changes on files the commit does not touch", () => {
    const forecasts = forecastCherryPickConflicts(commit(["a.ts", [1, 3]]), [target("t1", "b.ts", [1, 3])]);
    expect(forecasts).toEqual([{ commit: "abc123", path: "a.ts", status: "clean", overlaps: [], conflictingChanges: [] }]);
  });

  it("lets a conflict outrank adjacency and lists every involved change", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts", [10, 20]]), [
      target("t2", "a.ts", [21, 22]),
      target("t1", "a.ts", [12, 13]),
    ]);
    expect(forecast.status).toBe("conflict");
    expect(forecast.overlaps).toEqual([{ start: 12, end: 13 }]);
    expect(forecast.conflictingChanges).toEqual(["t1", "t2"]);
  });

  it("merges overlapping intersections from several target changes", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts", [1, 50]]), [
      target("t1", "a.ts", [5, 10]),
      target("t2", "a.ts", [8, 15]),
      target("t3", "a.ts", [40, 60]),
    ]);
    expect(forecast.overlaps).toEqual([
      { start: 5, end: 15 },
      { start: 40, end: 50 },
    ]);
    expect(forecast.conflictingChanges).toEqual(["t1", "t2", "t3"]);
  });

  it("merges duplicate commit entries for the same path", () => {
    const forecasts = forecastCherryPickConflicts(commit(["a.ts", [1, 4]], ["a.ts", [3, 8]]), [target("t1", "a.ts", [6, 7])]);
    expect(forecasts).toHaveLength(1);
    expect(forecasts[0].overlaps).toEqual([{ start: 6, end: 7 }]);
  });

  it("deduplicates a target change hitting several commit ranges", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts", [1, 2], [10, 12]]), [target("t1", "a.ts", [2, 3], [11, 11])]);
    expect(forecast.conflictingChanges).toEqual(["t1"]);
    expect(forecast.overlaps).toEqual([
      { start: 2, end: 2 },
      { start: 11, end: 11 },
    ]);
  });

  it("forecasts files touched with no ranges as clean", () => {
    const [forecast] = forecastCherryPickConflicts(commit(["a.ts"]), [target("t1", "a.ts", [1, 1])]);
    expect(forecast.status).toBe("clean");
  });

  it("returns an empty forecast for a commit without changes", () => {
    expect(forecastCherryPickConflicts(commit(), [target("t1", "a.ts", [1, 1])])).toEqual([]);
  });

  it("produces the same output regardless of input order", () => {
    const changes = commit(["z.ts", [1, 10]], ["a.ts", [5, 5]], ["m.ts", [3, 4]]);
    const targets = [target("t2", "z.ts", [8, 12]), target("t1", "z.ts", [2, 3]), target("t3", "m.ts", [5, 6])];
    const forward = forecastCherryPickConflicts(changes, targets);
    const reversed = forecastCherryPickConflicts(
      { ...changes, changes: [...changes.changes].reverse() },
      [...targets].reverse(),
    );
    expect(reversed).toEqual(forward);
    expect(forward.map((f) => [f.path, f.status])).toEqual([
      ["a.ts", "clean"],
      ["m.ts", "adjacent"],
      ["z.ts", "conflict"],
    ]);
    expect(forward[2].overlaps).toEqual([
      { start: 2, end: 3 },
      { start: 8, end: 10 },
    ]);
  });

  it("does not mutate its inputs", () => {
    const changes = commit(["a.ts", [5, 9], [1, 6]]);
    const targets = [target("t1", "a.ts", [4, 8])];
    const snapshot = JSON.stringify([changes, targets]);
    forecastCherryPickConflicts(changes, targets);
    expect(JSON.stringify([changes, targets])).toBe(snapshot);
  });

  it("rejects invalid input", () => {
    expect(() => forecastCherryPickConflicts({ sha: "", changes: [] }, [])).toThrow("Commit sha must not be empty");
    expect(() => forecastCherryPickConflicts(commit(["", [1, 1]]), [])).toThrow("File path must not be empty");
    expect(() => forecastCherryPickConflicts(commit(["a.ts", [0, 1]]), [])).toThrow("Invalid line range 0-1 for a.ts");
    expect(() => forecastCherryPickConflicts(commit(["a.ts", [5, 4]]), [])).toThrow("Invalid line range 5-4 for a.ts");
    expect(() => forecastCherryPickConflicts(commit(["a.ts", [1.5, 2]]), [])).toThrow("Invalid line range");
    expect(() => forecastCherryPickConflicts(commit(), [target("", "a.ts", [1, 1])])).toThrow(
      "Target change id must not be empty",
    );
    expect(() => forecastCherryPickConflicts(commit(), [target("t1", "b.ts", [3, 2])])).toThrow(
      "Invalid line range 3-2 for b.ts",
    );
  });
});
