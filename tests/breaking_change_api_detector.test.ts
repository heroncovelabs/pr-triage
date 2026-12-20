import { describe, expect, it } from "vitest";
import { detectBreakingApiChanges, type ApiSymbol } from "../src/breaking_change_api_detector.js";

describe("detectBreakingApiChanges", () => {
  it("returns no changes for identical inventories", () => {
    const inventory: ApiSymbol[] = [
      { name: "parse", arity: 1, returnKind: "object" },
      { name: "VERSION" },
    ];
    expect(detectBreakingApiChanges(inventory, inventory)).toEqual([]);
  });

  it("returns no changes for empty inventories", () => {
    expect(detectBreakingApiChanges([], [])).toEqual([]);
  });

  it("reports removed exports", () => {
    expect(detectBreakingApiChanges([{ name: "legacy", arity: 0 }], [])).toEqual([
      { name: "legacy", kind: "removed-export", before: "exported", after: "missing", message: 'Export "legacy" was removed.' },
    ]);
  });

  it("ignores added exports", () => {
    expect(detectBreakingApiChanges([], [{ name: "fresh", arity: 2, returnKind: "string" }])).toEqual([]);
  });

  it("reports arity increases and decreases", () => {
    const changes = detectBreakingApiChanges(
      [
        { name: "grow", arity: 1 },
        { name: "shrink", arity: 3 },
      ],
      [
        { name: "grow", arity: 2 },
        { name: "shrink", arity: 0 },
      ],
    );
    expect(changes).toEqual([
      { name: "grow", kind: "changed-arity", before: "1", after: "2", message: 'Export "grow" changed arity from 1 to 2.' },
      { name: "shrink", kind: "changed-arity", before: "3", after: "0", message: 'Export "shrink" changed arity from 3 to 0.' },
    ]);
  });

  it("reports changed return kinds and trims labels before comparing", () => {
    const changes = detectBreakingApiChanges(
      [
        { name: "load", returnKind: "string" },
        { name: "same", returnKind: " void " },
      ],
      [
        { name: "load", returnKind: "promise" },
        { name: "same", returnKind: "void" },
      ],
    );
    expect(changes).toEqual([
      {
        name: "load",
        kind: "changed-return-kind",
        before: "string",
        after: "promise",
        message: 'Export "load" changed return kind from string to promise.',
      },
    ]);
  });

  it("reports both arity and return kind changes for one symbol in a fixed order", () => {
    const changes = detectBreakingApiChanges(
      [{ name: "fetch", arity: 1, returnKind: "object" }],
      [{ name: "fetch", arity: 2, returnKind: "promise" }],
    );
    expect(changes.map((change) => change.kind)).toEqual(["changed-arity", "changed-return-kind"]);
  });

  it("does not compare metadata missing from either side", () => {
    const changes = detectBreakingApiChanges(
      [
        { name: "a", arity: 1 },
        { name: "b", returnKind: "string" },
        { name: "c" },
        { name: "d", returnKind: "" },
      ],
      [
        { name: "a" },
        { name: "b" },
        { name: "c", arity: 4, returnKind: "number" },
        { name: "d", returnKind: "number" },
      ],
    );
    expect(changes).toEqual([]);
  });

  it("sorts changes by name then kind regardless of input order", () => {
    const before: ApiSymbol[] = [
      { name: "zeta", arity: 1 },
      { name: "alpha", returnKind: "string" },
      { name: "Beta" },
      { name: "mid", arity: 0, returnKind: "void" },
    ];
    const after: ApiSymbol[] = [
      { name: "mid", arity: 1, returnKind: "number" },
      { name: "zeta", arity: 2 },
      { name: "alpha", returnKind: "number" },
    ];
    const expected = [
      ["Beta", "removed-export"],
      ["alpha", "changed-return-kind"],
      ["mid", "changed-arity"],
      ["mid", "changed-return-kind"],
      ["zeta", "changed-arity"],
    ];
    const forward = detectBreakingApiChanges(before, after);
    const reversed = detectBreakingApiChanges([...before].reverse(), [...after].reverse());
    expect(forward.map((change) => [change.name, change.kind])).toEqual(expected);
    expect(reversed).toEqual(forward);
  });

  it("does not mutate its inputs", () => {
    const before: ApiSymbol[] = [{ name: "b" }, { name: "a", arity: 1 }];
    const after: ApiSymbol[] = [{ name: "a", arity: 2 }];
    const snapshot = JSON.stringify([before, after]);
    detectBreakingApiChanges(before, after);
    expect(JSON.stringify([before, after])).toBe(snapshot);
  });

  it("rejects duplicate symbol names", () => {
    expect(() => detectBreakingApiChanges([{ name: "x" }, { name: "x" }], [])).toThrow(
      'before inventory lists "x" more than once.',
    );
    expect(() => detectBreakingApiChanges([], [{ name: "y" }, { name: "y" }])).toThrow(
      'after inventory lists "y" more than once.',
    );
  });

  it("rejects negative or non-integer arity", () => {
    expect(() => detectBreakingApiChanges([{ name: "f", arity: -1 }], [])).toThrow(RangeError);
    expect(() => detectBreakingApiChanges([], [{ name: "g", arity: 1.5 }])).toThrow(RangeError);
    expect(() => detectBreakingApiChanges([], [{ name: "h", arity: Number.NaN }])).toThrow(RangeError);
  });
});
