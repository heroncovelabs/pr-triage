import { describe, expect, it } from "vitest";
import { mapFailuresToPackages } from "../src/monorepo.js";
import type { PackageFailure, PackageFailureGroup } from "../src/monorepo.js";

function groupRoots<T extends PackageFailure>(
  groups: readonly PackageFailureGroup<T>[],
): string[] {
  return groups.map((group) => group.packageRoot);
}

describe("mapFailuresToPackages", () => {
  it("groups failures using both file and filePath while preserving extra fields", () => {
    const ui = { file: "packages/ui/src/button.ts", line: 12, summary: "boom" };
    const core = {
      filePath: "packages/core/src/index.ts",
      testName: "core works",
      message: "expected true",
    };

    const groups = mapFailuresToPackages([ui, core], ["packages/ui", "packages/core"]);

    expect(groups).toEqual([
      { packageRoot: "packages/core", failures: [core] },
      { packageRoot: "packages/ui", failures: [ui] },
    ]);
    expect(groups[0].failures[0]).toBe(core);
    expect(groups[1].failures[0]).toBe(ui);
  });

  it("assigns each failure to the deepest matching package root", () => {
    const app = { file: "packages/app/index.ts", id: "app" };
    const feature = { file: "packages/app/feature/index.ts", id: "feature" };
    const deep = { file: "packages/app/feature/deep/index.ts", id: "deep" };

    const groups = mapFailuresToPackages(
      [deep, app, feature],
      ["packages/app/feature/deep", "packages/app", "packages/app/feature"],
    );

    expect(groups).toEqual([
      { packageRoot: "packages/app", failures: [app] },
      { packageRoot: "packages/app/feature", failures: [feature] },
      { packageRoot: "packages/app/feature/deep", failures: [deep] },
    ]);
  });

  it("matches a file path exactly equal to a package root", () => {
    const plain = { file: "packages/ui", id: "plain" };
    const dotted = { filePath: "./packages/ui/.", id: "dotted" };
    const trailing = { file: "packages/ui/", id: "trailing" };

    const groups = mapFailuresToPackages(
      [plain, dotted, trailing],
      ["packages/ui/"],
    );

    expect(groups).toEqual([
      { packageRoot: "packages/ui", failures: [plain, dotted, trailing] },
    ]);
  });

  it("does not match roots across partial path segments", () => {
    const inside = { file: "packages/ui/button.ts", id: "inside" };
    const dashed = { file: "packages/ui-extra/a.ts", id: "dashed" };
    const suffixed = { file: "packages/ui2/a.ts", id: "suffixed" };

    const groups = mapFailuresToPackages(
      [inside, dashed, suffixed],
      ["packages/ui"],
    );

    expect(groups).toEqual([{ packageRoot: "packages/ui", failures: [inside] }]);
  });

  it("normalizes whitespace, separators, dot segments and safe dot-dot segments", () => {
    const first = {
      file: "  .\\packages\\ui\\src\\components\\..\\button.ts  ",
      id: "first",
    };
    const second = { file: "packages/ui/src/../index.ts", id: "second" };
    const moved = { file: "packages/ui/../core/index.ts", id: "moved" };
    const escaped = { file: "packages/ui/../../outside.ts", id: "escaped" };

    const groups = mapFailuresToPackages(
      [first, second, moved, escaped],
      ["  ./packages//ui/  ", "packages\\core"],
    );

    expect(groups).toEqual([
      { packageRoot: "packages/core", failures: [moved] },
      { packageRoot: "packages/ui", failures: [first, second] },
    ]);
  });

  it("deduplicates roots that normalize to the same path", () => {
    const failure = { filePath: "packages/ui/a.ts" };

    const groups = mapFailuresToPackages(
      [failure],
      ["packages/ui", "./packages//ui/", "packages\\ui", "packages/ui/src/.."],
    );

    expect(groups).toEqual([{ packageRoot: "packages/ui", failures: [failure] }]);
  });

  it("sorts groups by code unit regardless of packageRoots input order", () => {
    const failures = [
      { file: "packages/zeta/z.ts", id: "z" },
      { file: "packages/alpha/a.ts", id: "a" },
      { file: "packages/middle/m.ts", id: "m" },
    ];
    const roots = ["packages/zeta", "packages/alpha", "packages/middle"];

    const first = mapFailuresToPackages(failures, roots);
    const second = mapFailuresToPackages(failures, [...roots].reverse());

    expect(groupRoots(first)).toEqual([
      "packages/alpha",
      "packages/middle",
      "packages/zeta",
    ]);
    expect(second).toEqual(first);
  });

  it("preserves failure input order and object identity within a group", () => {
    const first = { filePath: "packages/ui/a.ts", id: 1 };
    const second = { filePath: "packages/ui/b.ts", id: 2 };
    const third = { filePath: "packages/ui/c.ts", id: 3 };

    const groups = mapFailuresToPackages(
      [second, third, first],
      ["packages/ui"],
    );

    expect(groups).toHaveLength(1);
    expect(groups[0].failures).toEqual([second, third, first]);
    expect(groups[0].failures[0]).toBe(second);
    expect(groups[0].failures[1]).toBe(third);
    expect(groups[0].failures[2]).toBe(first);
  });

  it("omits unmatched, blank, null, undefined and non-string paths", () => {
    const valid = { file: "packages/ui/valid.ts", id: "valid" };
    const fallback = { file: null, filePath: "packages/ui/fallback.ts", id: "fallback" };
    const kept = { filePath: "packages/ui/kept.ts", id: "kept" };
    const failures = [
      valid,
      fallback,
      { file: null, id: "null" },
      { file: undefined, id: "undefined" },
      { file: "   ", id: "blank" },
      { file: "../outside.ts", id: "outside" },
      { file: 7, filePath: "packages/ui/not-used.ts", id: "numeric-file" },
      { filePath: {}, id: "object-file-path" },
      null,
      "packages/ui/nope.ts",
      kept,
    ] as unknown as PackageFailure[];
    const roots = [
      "packages/ui",
      "",
      "   ",
      null,
      undefined,
      42,
      {},
    ] as unknown as string[];

    const groups = mapFailuresToPackages(failures, roots);

    expect(groups).toEqual([
      { packageRoot: "packages/ui", failures: [valid, fallback, kept] },
    ]);
  });

  it("returns empty results for empty inputs and roots without failures", () => {
    const failure = { file: "packages/ui/a.ts" };

    expect(mapFailuresToPackages([], [])).toEqual([]);
    expect(mapFailuresToPackages([], ["packages/ui"])).toEqual([]);
    expect(mapFailuresToPackages([failure], [])).toEqual([]);
    expect(mapFailuresToPackages([failure], ["packages/core"])).toEqual([]);
  });

  it("does not mutate failures, roots, or failure objects", () => {
    const failures = [
      { file: "./packages/ui/b.ts", meta: { order: 2 } },
      { filePath: "packages/ui/a.ts", meta: { order: 1 } },
    ];
    const roots = ["./packages/ui/", "packages/core"];
    const failuresSnapshot = structuredClone(failures);
    const rootsSnapshot = [...roots];

    mapFailuresToPackages(failures, roots);

    expect(failures).toEqual(failuresSnapshot);
    expect(roots).toEqual(rootsSnapshot);
  });

  it("is deterministic across repeated calls", () => {
    const failures = [
      { file: "packages/ui/b.ts", id: 1 },
      { file: "packages/core/a.ts", id: 2 },
      { file: "packages/ui/a.ts", id: 3 },
    ];
    const roots = ["packages/ui", "packages/core"];

    const first = mapFailuresToPackages(failures, roots);
    const second = mapFailuresToPackages(failures, roots);

    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(second[0].failures).not.toBe(first[0].failures);
  });

  it("treats '.' as the relative repository root only", () => {
    const relative = { file: "packages/ui/a.ts", id: "relative" };
    const dotted = { file: "./packages/core/b.ts", id: "dotted" };
    const resolved = { file: "packages/ui/../core/c.ts", id: "resolved" };
    const absolute = { file: "/repo/packages/ui/d.ts", id: "absolute" };
    const escaping = { file: "../outside.ts", id: "escaping" };
    const escapedAfterResolution = {
      file: "packages/../../outside.ts",
      id: "escaped-after-resolution",
    };

    const groups = mapFailuresToPackages(
      [relative, dotted, resolved, absolute, escaping, escapedAfterResolution],
      ["."],
    );

    expect(groups).toEqual([
      { packageRoot: ".", failures: [relative, dotted, resolved] },
    ]);
  });

  it("prefers concrete roots over '.' while retaining '.' for top-level files", () => {
    const nested = { file: "packages/ui/a.ts", id: "nested" };
    const topLevel = { file: "README.md", id: "top" };

    const groups = mapFailuresToPackages(
      [nested, topLevel],
      [".", "packages/ui"],
    );

    expect(groups).toEqual([
      { packageRoot: ".", failures: [topLevel] },
      { packageRoot: "packages/ui", failures: [nested] },
    ]);
  });

  it("supports POSIX absolute paths and filesystem roots", () => {
    const absolute = { file: "/repo/packages/ui/a.ts", id: "absolute" };
    const relative = { file: "repo/packages/ui/a.ts", id: "relative" };
    const rootFile = { file: "/etc/hosts", id: "root" };

    const groups = mapFailuresToPackages(
      [absolute, relative, rootFile],
      ["/repo/packages/", "repo/packages", "/"],
    );

    expect(groups).toEqual([
      { packageRoot: "/", failures: [rootFile] },
      { packageRoot: "/repo/packages", failures: [absolute] },
      { packageRoot: "repo/packages", failures: [relative] },
    ]);
  });

  it("supports Windows drive paths and roots after separator normalization", () => {
    const nested = { file: "C:\\repo\\packages\\ui\\src\\a.ts", id: "nested" };
    const elsewhere = { file: "C:/other/b.ts", id: "elsewhere" };
    const otherDrive = { file: "D:\\repo\\packages\\ui\\c.ts", id: "other-drive" };

    const groups = mapFailuresToPackages(
      [nested, elsewhere, otherDrive],
      ["C:\\repo\\packages\\ui\\", "C:\\", "D:\\repo\\packages"],
    );

    expect(groups).toEqual([
      { packageRoot: "C:/", failures: [elsewhere] },
      { packageRoot: "C:/repo/packages/ui", failures: [nested] },
      { packageRoot: "D:/repo/packages", failures: [otherDrive] },
    ]);
  });
});