import { describe, expect, it } from "vitest";
import {
  buildWaveConflictDetector,
  detectWaveConflicts,
  type InterfaceSignature,
  type WaveTask,
} from "../src/swarm_wave_conflict_detector.js";

function iface(
  name: string,
  signature: string,
  path?: string | null,
): InterfaceSignature {
  return path === undefined ? { name, signature } : { name, signature, path };
}

describe("detectWaveConflicts", () => {
  it("returns no conflicts for an empty wave", () => {
    expect(detectWaveConflicts([])).toEqual({ conflicts: [], conflictFree: [] });
  });

  it("reports tasks writing disjoint files as conflict-free, sorted", () => {
    const report = detectWaveConflicts([
      { id: "b", files: ["src/b.ts"] },
      { id: "a", files: ["src/a.ts"] },
    ]);
    expect(report.conflicts).toEqual([]);
    expect(report.conflictFree).toEqual(["a", "b"]);
  });

  it("treats a task with no declared files or interfaces as conflict-free", () => {
    expect(detectWaveConflicts([{ id: "a" }])).toEqual({ conflicts: [], conflictFree: ["a"] });
    expect(detectWaveConflicts([{ id: "a", files: [], exports: [], interfaces: [] }])).toEqual({
      conflicts: [],
      conflictFree: ["a"],
    });
  });

  it("flags a single overlapping file as low severity", () => {
    const report = detectWaveConflicts([
      { id: "b", files: ["src/x.ts"] },
      { id: "a", files: ["src/x.ts"] },
    ]);
    expect(report).toEqual({
      conflicts: [{ a: "a", b: "b", paths: ["src/x.ts"], severity: "low" }],
      conflictFree: [],
    });
  });

  it("flags two overlapping files as medium severity with sorted paths", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", files: ["src/y.ts", "src/x.ts"] },
      { id: "b", files: ["src/x.ts", "src/y.ts"] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/x.ts", "src/y.ts"], severity: "medium" },
    ]);
  });

  it("flags three or more overlapping files as high severity", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", files: ["c.ts", "a.ts", "b.ts", "d.ts"] },
      { id: "b", files: ["a.ts", "b.ts", "c.ts", "d.ts"] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["a.ts", "b.ts", "c.ts", "d.ts"], severity: "high" },
    ]);
  });

  it("deduplicates repeated file entries within one task", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", files: ["src/x.ts", "src/x.ts", "./src//x.ts"] },
      { id: "b", files: ["src\\x.ts"] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/x.ts"], severity: "low" },
    ]);
  });

  it("detects a signature clash between the same interface name", () => {
    const { conflicts, conflictFree } = detectWaveConflicts([
      {
        id: "a",
        interfaces: [iface("parse", "export function parse(x: string): number", "src/parse.ts")],
      },
      {
        id: "b",
        interfaces: [iface("parse", "export function parse(x: string): string", "src/parse.ts")],
      },
      { id: "c", files: ["src/other.ts"] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/parse.ts"], severity: "medium" },
    ]);
    expect(conflictFree).toEqual(["c"]);
  });

  it("does not clash when both tasks declare the identical signature", () => {
    const report = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "export function parse(x: string): number")] },
      { id: "b", interfaces: [iface("parse", "export function parse(x: string): number")] },
    ]);
    expect(report).toEqual({ conflicts: [], conflictFree: ["a", "b"] });
  });

  it("ignores formatting-only differences in signatures", () => {
    const report = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "export function parse(x: string): number")] },
      {
        id: "b",
        interfaces: [iface("parse", "  export  function parse(x:  string):   number  ")],
      },
    ]);
    expect(report.conflicts).toEqual([]);
    expect(report.conflictFree).toEqual(["a", "b"]);
  });

  it("treats differently named interfaces as independent", () => {
    const report = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "f(x: string): number", "src/a.ts")] },
      { id: "b", interfaces: [iface("serialize", "f(x: string): number", "src/a.ts")] },
    ]);
    expect(report.conflicts).toEqual([]);
    expect(report.conflictFree).toEqual(["a", "b"]);
  });

  it("collects both declaring paths of a clash and sorts them", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "f(x: string): number", "src/z.ts")] },
      { id: "b", interfaces: [iface("parse", "f(x: string): string", "src/b.ts")] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/b.ts", "src/z.ts"], severity: "medium" },
    ]);
  });

  it("reports no paths when a signature clash carries no declaring path", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "x: number")] },
      { id: "b", interfaces: [iface("parse", "x: string", null)] },
    ]);
    expect(conflicts).toEqual([{ a: "a", b: "b", paths: [], severity: "medium" }]);
  });

  it("merges file overlap and signature clash on the same path without double counting", () => {
    const { conflicts } = detectWaveConflicts([
      {
        id: "a",
        files: ["src/p.ts"],
        interfaces: [iface("parse", "export function parse(x: string): number", "src/p.ts")],
      },
      {
        id: "b",
        files: ["src/p.ts"],
        interfaces: [iface("parse", "export function parse(x: string): string", "src/p.ts")],
      },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/p.ts"], severity: "medium" },
    ]);
  });

  it("scores three distinct conflicting paths on a signature clash as high", () => {
    const { conflicts } = detectWaveConflicts([
      {
        id: "a",
        files: ["src/a.ts", "src/b.ts"],
        interfaces: [iface("parse", "x: number", "src/a.ts")],
      },
      {
        id: "b",
        files: ["src/a.ts", "src/b.ts"],
        interfaces: [iface("parse", "x: string", "src/c.ts")],
      },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/a.ts", "src/b.ts", "src/c.ts"], severity: "high" },
    ]);
  });

  it("clashes when two tasks export the same name", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", files: ["src/a.ts"], exports: ["helper"] },
      { id: "b", files: ["src/b.ts"], exports: ["helper"] },
    ]);
    expect(conflicts).toEqual([{ a: "a", b: "b", paths: [], severity: "medium" }]);
  });

  it("does not clash when a shared export name has the identical signature", () => {
    const report = detectWaveConflicts([
      {
        id: "a",
        exports: ["parse"],
        interfaces: [iface("parse", "x: number", "src/parse.ts")],
      },
      {
        id: "b",
        exports: ["parse"],
        interfaces: [iface("parse", "x: number", "src/other.ts")],
      },
    ]);
    expect(report).toEqual({ conflicts: [], conflictFree: ["a", "b"] });
  });

  it("collects the declaring paths when a shared export clashes on signature", () => {
    const { conflicts } = detectWaveConflicts([
      {
        id: "a",
        exports: ["parse"],
        interfaces: [iface("parse", "x: number", "src/a.ts")],
      },
      {
        id: "b",
        exports: ["parse"],
        interfaces: [iface("parse", "x: string", "src/b.ts")],
      },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/a.ts", "src/b.ts"], severity: "medium" },
    ]);
  });

  it("merges an export clash with file overlap into one sorted path set", () => {
    const { conflicts } = detectWaveConflicts([
      {
        id: "a",
        files: ["src/a.ts", "src/b.ts"],
        exports: ["helper"],
        interfaces: [iface("helper", "x: number", "src/a.ts")],
      },
      {
        id: "b",
        files: ["src/a.ts", "src/b.ts"],
        exports: ["helper"],
        interfaces: [iface("helper", "x: string", "src/b.ts")],
      },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/a.ts", "src/b.ts"], severity: "medium" },
    ]);
  });

  it("treats independent exports as no conflict", () => {
    const report = detectWaveConflicts([
      { id: "a", exports: ["parse"] },
      { id: "b", exports: ["serialize"] },
    ]);
    expect(report).toEqual({ conflicts: [], conflictFree: ["a", "b"] });
  });

  it("normalizes paths before comparing", () => {
    const { conflicts, conflictFree } = detectWaveConflicts([
      { id: "a", files: ["./src//x.ts"] },
      { id: "b", files: ["src\\x.ts"] },
      { id: "c", files: ["   "] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/x.ts"], severity: "low" },
    ]);
    expect(conflictFree).toEqual(["c"]);
  });

  it("normalizes the declaring path of an interface", () => {
    const { conflicts } = detectWaveConflicts([
      { id: "a", interfaces: [iface("parse", "x: number", "./src//p.ts")] },
      { id: "b", interfaces: [iface("parse", "x: string", "src\\p.ts")] },
    ]);
    expect(conflicts).toEqual([
      { a: "a", b: "b", paths: ["src/p.ts"], severity: "medium" },
    ]);
  });

  it("emits one conflict per task pair, sorted by pair id", () => {
    const { conflicts, conflictFree } = detectWaveConflicts([
      { id: "c", files: ["z.ts", "a.ts"] },
      { id: "a", files: ["z.ts", "a.ts"] },
      { id: "b", files: ["a.ts"] },
      { id: "solo", files: ["only-solo.ts"] },
    ]);
    expect(conflicts.map((c) => `${c.a}-${c.b}:${c.paths.join(",")}:${c.severity}`)).toEqual([
      "a-b:a.ts:low",
      "a-c:a.ts,z.ts:medium",
      "b-c:a.ts:low",
    ]);
    expect(conflictFree).toEqual(["solo"]);
  });

  it("is independent of input order", () => {
    const tasks: WaveTask[] = [
      {
        id: "a",
        files: ["x.ts", "y.ts"],
        interfaces: [iface("parse", "x: number", "x.ts")],
      },
      {
        id: "b",
        files: ["x.ts"],
        interfaces: [iface("parse", "x: string", "x.ts")],
      },
      { id: "c", files: ["y.ts"], exports: ["helper-a"] },
      { id: "d", files: ["w.ts"], exports: ["helper-a"] },
      { id: "e", files: ["e.ts"] },
    ];
    const expected = detectWaveConflicts(tasks);
    expect(expected.conflicts.length).toBeGreaterThan(0);
    expect(detectWaveConflicts([...tasks].reverse())).toEqual(expected);
    expect(detectWaveConflicts([tasks[2], tasks[4], tasks[0], tasks[3], tasks[1]])).toEqual(expected);
  });

  it("does not mutate its input", () => {
    const files = ["src/x.ts", "src/y.ts"];
    const interfaces: InterfaceSignature[] = [iface("parse", "x:  number", "src/x.ts")];
    const tasks: WaveTask[] = [
      { id: "a", files, interfaces, exports: ["helper"] },
      { id: "b", files: ["src/x.ts"], exports: ["helper"] },
      { id: "c", files: ["src/z.ts"] },
    ];
    const snapshot = JSON.stringify(tasks);
    detectWaveConflicts(tasks);
    expect(JSON.stringify(tasks)).toBe(snapshot);
    expect(files).toEqual(["src/x.ts", "src/y.ts"]);
    expect(interfaces).toEqual([iface("parse", "x:  number", "src/x.ts")]);
  });

  it("returns fresh output objects that do not alias later calls", () => {
    const tasks: WaveTask[] = [
      { id: "a", files: ["src/x.ts"] },
      { id: "b", files: ["src/x.ts"] },
    ];
    const first = detectWaveConflicts(tasks);
    const second = detectWaveConflicts(tasks);
    expect(second).toEqual(first);
    first.conflicts[0]?.paths.push("mutated.ts");
    expect(second.conflicts[0]?.paths).toEqual(["src/x.ts"]);
  });

  it("rejects duplicate task ids", () => {
    expect(() =>
      detectWaveConflicts([
        { id: "a", files: ["src/x.ts"] },
        { id: "a", files: ["src/y.ts"] },
      ]),
    ).toThrow("Duplicate task id: a");
  });

  it("rejects a blank interface name", () => {
    expect(() =>
      detectWaveConflicts([{ id: "a", interfaces: [iface("   ", "x: number")] }]),
    ).toThrow("Empty interface name for task a");
  });

  it("rejects a blank export name", () => {
    expect(() => detectWaveConflicts([{ id: "a", exports: ["  "] }])).toThrow(
      "Empty export name for task a",
    );
  });

  it("rejects two different signatures for one symbol within a task", () => {
    expect(() =>
      detectWaveConflicts([
        {
          id: "a",
          interfaces: [iface("parse", "x: number"), iface("parse", "x: string")],
        },
      ]),
    ).toThrow("Conflicting signatures for parse in task a");
  });

  it("accepts an idempotent re-declaration within one task", () => {
    expect(
      detectWaveConflicts([
        {
          id: "a",
          interfaces: [iface("parse", "x: number"), iface("parse", "x:  number", "src/p.ts")],
        },
      ]),
    ).toEqual({ conflicts: [], conflictFree: ["a"] });
  });

  it("counts only pairwise-conflicting tasks as conflicted", () => {
    const report = detectWaveConflicts([
      { id: "a", files: ["shared.ts"] },
      { id: "b", files: ["shared.ts"] },
      { id: "c", files: ["c.ts"] },
      { id: "d", interfaces: [iface("parse", "x: number")] },
      { id: "e", interfaces: [iface("serialize", "y: number")] },
    ]);
    expect(report.conflicts).toEqual([
      { a: "a", b: "b", paths: ["shared.ts"], severity: "low" },
    ]);
    expect(report.conflictFree).toEqual(["c", "d", "e"]);
  });
});

describe("buildWaveConflictDetector", () => {
  it("detects the same conflicts as detectWaveConflicts", () => {
    const tasks: WaveTask[] = [
      { id: "a", files: ["src/x.ts", "src/y.ts"], exports: ["helper"] },
      { id: "b", files: ["src/x.ts", "src/y.ts"], exports: ["helper"] },
      { id: "c", files: ["src/c.ts"], interfaces: [iface("parse", "x: number", "src/c.ts")] },
      { id: "d", files: ["src/d.ts"], interfaces: [iface("parse", "x: string", "src/d.ts")] },
      { id: "e", files: ["src/e.ts"] },
    ];
    const expected = detectWaveConflicts(tasks);
    expect(expected.conflicts.length).toBeGreaterThan(0);
    expect(buildWaveConflictDetector(tasks).detect()).toEqual(expected);
  });

  it("handles an empty catalog", () => {
    const detector = buildWaveConflictDetector([]);
    expect(detector.detect()).toEqual({ conflicts: [], conflictFree: [] });
    expect(detector.tasks).toEqual([]);
  });

  it("validates the catalog eagerly", () => {
    expect(() =>
      buildWaveConflictDetector([
        { id: "a", files: ["src/x.ts"] },
        { id: "a", files: ["src/y.ts"] },
      ]),
    ).toThrow("Duplicate task id: a");
  });

  it("is repeatable and keeps a snapshot of the catalog", () => {
    const tasks: WaveTask[] = [
      { id: "a", files: ["src/x.ts"] },
      { id: "b", files: ["src/x.ts"] },
    ];
    const detector = buildWaveConflictDetector(tasks);
    tasks.push({ id: "c", files: ["src/x.ts"] });
    expect(detector.tasks.map((task) => task.id)).toEqual(["a", "b"]);
    const first = detector.detect();
    expect(first).toEqual({
      conflicts: [{ a: "a", b: "b", paths: ["src/x.ts"], severity: "low" }],
      conflictFree: [],
    });
    expect(detector.detect()).toEqual(first);
  });

  it("checks another wave with detectFor using the same rules", () => {
    const detector = buildWaveConflictDetector([{ id: "a", files: ["src/a.ts"] }]);
    const other: WaveTask[] = [
      { id: "z", files: ["src/z.ts"], interfaces: [iface("parse", "x: number", "src/z.ts")] },
      { id: "y", files: ["src/z.ts"], interfaces: [iface("parse", "x: string", "src/z.ts")] },
    ];
    expect(detector.detectFor(other)).toEqual(detectWaveConflicts(other));
    expect(detector.detect()).toEqual({ conflicts: [], conflictFree: ["a"] });
  });

  it("propagates validation errors from detectFor", () => {
    const detector = buildWaveConflictDetector([]);
    expect(() =>
      detector.detectFor([
        { id: "a" },
        { id: "a" },
      ]),
    ).toThrow("Duplicate task id: a");
  });

  it("is lazy about the wave it is asked to check", () => {
    const detector = buildWaveConflictDetector([]);
    const wave: WaveTask[] = [
      { id: "b", files: ["shared.ts", "also.ts"] },
      { id: "a", files: ["shared.ts", "also.ts"] },
    ];
    expect(detector.detectFor(wave)).toEqual(detector.detectFor([...wave].reverse()));
  });
});
