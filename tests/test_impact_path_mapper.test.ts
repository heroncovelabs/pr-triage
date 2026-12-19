import { describe, expect, it } from "vitest";
import { mapTestImpact } from "../src/test_impact_path_mapper.js";
import type { TestImpactMap } from "../src/test_impact_path_mapper.js";

// Candidate tests used by the shared fixtures. They live in the source root
// (`src/` and the repository root), where the directory rule applies in full.
const candidateTests = [
  "src/foo.test.ts",
  "src/render.test.ts",
  "src/render_table.test.ts",
  "tests/app.spec.tsx",
  "tests/index.ts",
  "tests/docs.test.ts",
];

describe("mapTestImpact: directory rule", () => {
  it("selects the test file that shares the changed file's directory", () => {
    expect(mapTestImpact(["src/foo.ts"], ["src/foo.test.ts", "tests/other.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("selects every test file of the changed file's directory", () => {
    expect(
      mapTestImpact(["tests/helpers.ts"], ["tests/app.spec.tsx", "tests/parsers.test.ts"]),
    ).toEqual({
      tests: {
        "tests/app.spec.tsx": ["tests/helpers.ts"],
        "tests/parsers.test.ts": ["tests/helpers.ts"],
      },
      unused: [],
    });
  });

  it("applies the directory rule to the repository root", () => {
    expect(mapTestImpact(["index.ts"], ["index.test.ts", "src/other.test.ts"])).toEqual({
      tests: { "index.test.ts": ["index.ts"] },
      unused: [],
    });
  });

  it("does not leave the top-level directory for its tests", () => {
    // `src/foo.ts` is in the directory of `src/foo.test.ts` and `tests/app.spec.tsx`
    // is not; the candidate tests of `src/` do not follow `tests/` files.
    const map = mapTestImpact(["tests/helpers.ts"], ["src/foo.test.ts", "src/render.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["tests/helpers.ts"] });
  });

  it("does not treat a sibling or prefix-named directory as the test's directory", () => {
    // `src/bar/a.ts` is not in `src/foo/`, and `src/footprint/a.ts` is not
    // `src/foo/a.ts`; neither shares a stem with the candidate tests.
    const map = mapTestImpact(
      ["src/bar/a.ts", "src/footprint/a.ts", "src/foo/../bar/a.ts"],
      ["src/foo/a.test.ts", "src/foo/z.test.ts"],
    );

    expect(map).toEqual({
      tests: {},
      unused: ["src/bar/a.ts", "src/footprint/a.ts"],
    });
  });

  it("does not match a directory name by string prefix", () => {
    // A candidate inside `tests/` is reached only when its directory is a
    // whole-segment ancestor of the changed file, so `tests/foo` never
    // matches `tests/foo2/...`; here `src/foo2.ts` reaches nothing in
    // `tests/foo/` nor `tests/foo2/`.
    const map = mapTestImpact(["src/foo2.ts"], ["tests/foo/x.test.ts", "tests/foo2/y.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["src/foo2.ts"] });
  });

  it("matches a directory prefix only at a whole segment", () => {
    // The same change here reaches `src/foo/a.test.ts` through its stem
    // (`foo` starts `foo2`), never because `src/foo2` starts with `src/foo`.
    const map = mapTestImpact(["src/foo2.ts"], ["src/foo/a.test.ts"]);

    expect(map).toEqual({ tests: { "src/foo/a.test.ts": ["src/foo2.ts"] }, unused: [] });
  });

  it("does not treat a sibling directory as the test's directory", () => {
    const map = mapTestImpact(["src/bar/a.ts"], ["src/foo/a.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["src/bar/a.ts"] });
  });

  it("selects a test file directly when the changed path is the test file itself", () => {
    expect(mapTestImpact(["src/foo.test.ts"], ["src/foo.test.ts", "tests/index.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.test.ts"] },
      unused: [],
    });
  });

  it("selects the other tests in the directory of a changed test file", () => {
    expect(
      mapTestImpact(["tests/parsers.test.ts"], ["tests/parsers.test.ts", "tests/docs.test.ts"]),
    ).toEqual({
      tests: {
        "tests/docs.test.ts": ["tests/parsers.test.ts"],
        "tests/parsers.test.ts": ["tests/parsers.test.ts"],
      },
      unused: [],
    });
  });

  it("selects a nested test file for a change in the directory that leads to it", () => {
    const map = mapTestImpact(["src/foo.ts", "src/a.ts"], ["src/foo/bar.test.ts"]);

    expect(map.tests).toEqual({ "src/foo/bar.test.ts": ["src/a.ts", "src/foo.ts"] });
    expect(map.unused).toEqual([]);
  });

  it("keeps a top-level file out of a nested test's directory subtree", () => {
    // `src/foo/bar.test.ts` follows `src/a.ts` and `src/foo/b.ts`; it does not
    // follow a file directly in another top-level directory.
    const map = mapTestImpact(["tools/a.ts", "src/foo/deep/b.ts"], ["src/foo/bar.test.ts"]);

    expect(map.tests).toEqual({ "src/foo/bar.test.ts": ["src/foo/deep/b.ts"] });
    expect(map.unused).toEqual(["tools/a.ts"]);
  });

  it("does not select a source-root test for an unrelated nested file", () => {
    const map = mapTestImpact(["src/foo/thing.ts"], ["tests/other.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["src/foo/thing.ts"] });
  });

  it("selects a source-root test for a nested file with a matching stem", () => {
    // `src/foo.test.ts` lives in `src/`; the nested `src/foo/thing.ts` has
    // stem `foo`, which is exactly the test stem, so the stem rule reaches it.
    expect(mapTestImpact(["src/foo/thing.ts"], ["src/foo.test.ts"]).tests).toEqual({
      "src/foo.test.ts": ["src/foo/thing.ts"],
    });
  });

  it("reaches a source-root test from a nested file through the directory rule", () => {
    // Any file below `src/` is followed by every test in `src/`, including
    // `src/bar.test.ts`, whatever its stem.
    const map = mapTestImpact(["src/foo/thing.ts"], ["src/bar.test.ts"]);

    expect(map).toEqual({ tests: { "src/bar.test.ts": ["src/foo/thing.ts"] }, unused: [] });
  });

  it("selects a source-root test for a same-name file directly in another top-level directory", () => {
    const map = mapTestImpact(["tests/foo.ts"], ["src/foo.test.ts"]);

    expect(map.tests).toEqual({ "src/foo.test.ts": ["tests/foo.ts"] });
    expect(map.unused).toEqual([]);
  });
});

describe("mapTestImpact: stem-prefix rule", () => {
  it("matches a changed file whose stem extends the test stem", () => {
    // The stem rule needs a changed file below a top-level directory.
    const map = mapTestImpact(["lib/deep/render_helpers.ts"], ["tests/render.test.ts"]);

    expect(map.tests).toEqual({ "tests/render.test.ts": ["lib/deep/render_helpers.ts"] });
    expect(map.unused).toEqual([]);
  });

  it("matches several tests whose stems prefix the changed stem", () => {
    const map = mapTestImpact(
      ["lib/render_helpers.ts"],
      ["tests/render.test.ts", "tests/render_helpers.test.ts", "tests/render_table.test.ts"],
    );

    expect(map.tests).toEqual({
      "tests/render.test.ts": ["lib/render_helpers.ts"],
      "tests/render_helpers.test.ts": ["lib/render_helpers.ts"],
    });
    expect(map.unused).toEqual([]);
  });

  it("selects only the tests whose stems prefix the changed stem", () => {
    const map = mapTestImpact(
      ["lib/render_helpers.ts"],
      ["tests/render.test.ts", "tests/render_preview.test.ts", "tests/render_table.test.ts"],
    );

    expect(map.tests).toEqual({ "tests/render.test.ts": ["lib/render_helpers.ts"] });
    expect(map.unused).toEqual([]);
  });

  it("does not select a test whose stem extends the changed stem", () => {
    const map = mapTestImpact(["lib/render.ts"], ["tests/render_table.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["lib/render.ts"] });
  });

  it("requires the test stem at the start of the changed stem", () => {
    const map = mapTestImpact(["lib/prerender_helpers.ts", "lib/re_nder.ts"], ["tests/render.test.ts"]);

    expect(map).toEqual({
      tests: {},
      unused: ["lib/prerender_helpers.ts", "lib/re_nder.ts"],
    });
  });

  it("is case-sensitive", () => {
    const map = mapTestImpact(["lib/Render_helpers.ts"], ["tests/render.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["lib/Render_helpers.ts"] });
  });

  it("uses the first dot-separated component of dotted test names", () => {
    const map = mapTestImpact(
      ["lib/app.ts", "lib/app_config.json", "lib/other.ts"],
      ["tests/app.spec.tsx", "tests/app.test.ts"],
    );

    expect(map).toEqual({
      tests: {
        "tests/app.spec.tsx": ["lib/app.ts", "lib/app_config.json"],
        "tests/app.test.ts": ["lib/app.ts", "lib/app_config.json"],
      },
      unused: ["lib/other.ts"],
    });
  });

  it("uses the changed stem up to its first dot", () => {
    const map = mapTestImpact(
      ["lib/app.config.json", "lib/app_config.json", "lib/apx.ts"],
      ["tests/app.test.ts", "tests/app.spec.tsx", "tests/apx.test.ts"],
    );

    expect(map).toEqual({
      tests: {
        "tests/app.spec.tsx": ["lib/app.config.json", "lib/app_config.json"],
        "tests/app.test.ts": ["lib/app.config.json", "lib/app_config.json"],
        "tests/apx.test.ts": ["lib/apx.ts"],
      },
      unused: [],
    });
  });

  it("ignores file extensions when comparing stems", () => {
    const map = mapTestImpact(["lib/render.mjs", "lib/render.d.ts"], ["tests/render.test.ts"]);

    expect(map).toEqual({
      tests: { "tests/render.test.ts": ["lib/render.d.ts", "lib/render.mjs"] },
      unused: [],
    });
  });

  it("gives a dotted directory name no stem", () => {
    const map = mapTestImpact(["render/parse.ts", "lib/x/render/a.ts"], ["tests/render.test.ts"]);

    expect(map).toEqual({
      tests: {},
      unused: ["lib/x/render/a.ts", "render/parse.ts"],
    });
  });

  it("handles a test file without an extension", () => {
    expect(mapTestImpact(["lib/index_helpers.ts", "lib/index_more.ts"], ["tests/index"])).toEqual({
      tests: { "tests/index": ["lib/index_helpers.ts", "lib/index_more.ts"] },
      unused: [],
    });
  });

  it("handles dot-files without inventing an empty stem", () => {
    const map = mapTestImpact(
      ["lib/.env", "lib/.env.ts", "lib/other.ts"],
      ["tests/.test.ts", "tests/env.test.ts"],
    );

    expect(map).toEqual({
      tests: {},
      unused: ["lib/.env", "lib/.env.ts", "lib/other.ts"],
    });
  });

  it("deduplicates a test selected by both rules", () => {
    expect(mapTestImpact(["src/foo.ts"], ["src/foo.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("combines directory and stem matches from several changes", () => {
    const map = mapTestImpact(
      ["tests/render_helpers.ts", "src/foo.ts"],
      ["tests/render.test.ts", "src/foo.test.ts"],
    );

    expect(map).toEqual({
      tests: {
        "src/foo.test.ts": ["src/foo.ts"],
        "tests/render.test.ts": ["tests/render_helpers.ts"],
      },
      unused: [],
    });
  });
});

describe("mapTestImpact: unused diagnostics", () => {
  it("collects changed paths that reach no test", () => {
    const map = mapTestImpact(
      ["src/orphan.ts", "README.md", "src/foo.ts"],
      ["src/foo.test.ts", "tests/app.spec.tsx"],
    );

    // `src/orphan.ts` shares the directory of `src/foo.test.ts`, so it
    // reaches it; `README.md` is at the repository root and reaches nothing.
    expect(map).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts", "src/orphan.ts"] },
      unused: ["README.md"],
    });
  });

  it("reports a changed path that reaches no test even when a candidate shares its stem elsewhere", () => {
    const map = mapTestImpact(["lib/orphan.ts"], ["tests/app.spec.tsx", "src/foo.test.ts"]);

    expect(map).toEqual({ tests: {}, unused: ["lib/orphan.ts"] });
  });

  it("reports every changed path when there are no candidate tests", () => {
    expect(mapTestImpact(["src/b.ts", "src/a.ts"], [])).toEqual({
      tests: {},
      unused: ["src/a.ts", "src/b.ts"],
    });
  });

  it("omits candidate tests that no changed path selects", () => {
    const map = mapTestImpact(["src/foo.ts"], ["src/foo.test.ts", "tests/parsers.test.ts"]);

    expect(map.tests).toEqual({ "src/foo.test.ts": ["src/foo.ts"] });
    expect(map.tests).not.toHaveProperty("tests/parsers.test.ts");
    expect(map.unused).toEqual([]);
  });

  it("counts a changed candidate test as used", () => {
    expect(
      mapTestImpact(["tests/index.ts"], ["tests/index.ts", "tests/docs.test.ts"]),
    ).toEqual({
      tests: {
        "tests/docs.test.ts": ["tests/index.ts"],
        "tests/index.ts": ["tests/index.ts"],
      },
      unused: [],
    });
  });

  it("deduplicates repeated changed paths", () => {
    const map = mapTestImpact(
      ["src/foo.ts", "./src/foo.ts", "src//foo.ts", "src/foo.ts", "README.md", "./README.md"],
      ["src/foo.test.ts"],
    );

    expect(map).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: ["README.md"],
    });
  });

  it("deduplicates repeated candidate test files", () => {
    const map = mapTestImpact(
      ["src/foo.ts"],
      ["src/foo.test.ts", "./src/foo.test.ts", "src/foo.test.ts"],
    );

    expect(map.tests).toEqual({ "src/foo.test.ts": ["src/foo.ts"] });
  });

  it("ignores blank candidate test entries", () => {
    expect(mapTestImpact(["src/foo.ts"], ["", "  ", "src/foo.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("does not promote a changed test-like path into a candidate", () => {
    expect(mapTestImpact(["tests/new.test.ts"], ["tests/existing.test.ts"])).toEqual({
      tests: { "tests/existing.test.ts": ["tests/new.test.ts"] },
      unused: [],
    });

    expect(mapTestImpact(["other/new.test.ts"], ["tests/existing.test.ts"])).toEqual({
      tests: {},
      unused: ["other/new.test.ts"],
    });
  });
});

describe("mapTestImpact: path normalization", () => {
  it("normalizes separators, repeats, dot segments and surrounding whitespace", () => {
    expect(
      mapTestImpact(
        ["  ./src\\foo.ts  ", "src//./sub/../foo.ts"],
        ["./src/foo.test.ts"],
      ),
    ).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("normalizes dot segments that climb to another directory", () => {
    const map = mapTestImpact(["tests/../src/foo.ts"], ["src/foo.test.ts"]);

    expect(map).toEqual({ tests: { "src/foo.test.ts": ["src/foo.ts"] }, unused: [] });
  });

  it("normalizes candidate test paths before matching", () => {
    const map = mapTestImpact(["src/foo.ts"], [".\\src\\foo.test.ts", "src/./foo.test.ts"]);

    expect(map).toEqual({ tests: { "src/foo.test.ts": ["src/foo.ts"] }, unused: [] });
  });

  it("treats rooted paths as repository paths", () => {
    expect(mapTestImpact(["/src/foo.ts", "/elsewhere/x.ts"], ["src/foo.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: ["elsewhere/x.ts"],
    });
  });

  it("ignores changed paths that escape the repository root", () => {
    const map = mapTestImpact(
      ["../outside/foo.ts", "src/../../x.ts", "src/foo.ts"],
      ["src/foo.test.ts"],
    );

    expect(map).toEqual({ tests: { "src/foo.test.ts": ["src/foo.ts"] }, unused: [] });
  });

  it("ignores a changed path that is entirely parent segments", () => {
    expect(mapTestImpact(["..", "../..", "src/.."], ["src/foo.test.ts"])).toEqual({
      tests: {},
      unused: [],
    });
  });

  it("ignores candidate tests that escape the repository root", () => {
    const map = mapTestImpact(["src/foo.ts"], ["../foo.test.ts", "src/foo.test.ts"]);

    expect(map).toEqual({ tests: { "src/foo.test.ts": ["src/foo.ts"] }, unused: [] });
  });

  it("ignores blank changed path entries", () => {
    expect(mapTestImpact(["", "   ", "\t", "src/foo.ts"], ["src/foo.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("treats a lone dot or slash as a blank path rather than the repository root", () => {
    expect(mapTestImpact([".", "./", "/", "src/foo.ts"], ["src/foo.test.ts"])).toEqual({
      tests: { "src/foo.test.ts": ["src/foo.ts"] },
      unused: [],
    });
  });

  it("compares paths in Unicode NFC form", () => {
    const composed = "src/caf\u00e9.ts";
    const decomposed = "src/cafe\u0301.ts";
    const map = mapTestImpact([decomposed], ["src/caf\u00e9.test.ts"]);

    expect(Object.keys(map.tests)).toEqual(["src/caf\u00e9.test.ts"]);
    expect(map.tests["src/caf\u00e9.test.ts"]).toEqual([composed]);
    expect(map.unused).toEqual([]);
  });

  it("normalizes decomposed names in candidate test paths too", () => {
    const map = mapTestImpact(["src/cafe\u0301_helpers.ts"], ["src/cafe\u0301.test.ts"]);

    expect(map).toEqual({
      tests: { "src/caf\u00e9.test.ts": ["src/caf\u00e9_helpers.ts"] },
      unused: [],
    });
  });
});

describe("mapTestImpact: determinism and immutability", () => {
  it("returns empty structures for empty input", () => {
    expect(mapTestImpact([], [])).toEqual({ tests: {}, unused: [] });
    expect(mapTestImpact([], ["src/foo.test.ts"])).toEqual({ tests: {}, unused: [] });
    expect(mapTestImpact(["src/foo.ts"], [])).toEqual({ tests: {}, unused: ["src/foo.ts"] });
  });

  it("sorts candidate keys with code-unit order", () => {
    const map = mapTestImpact(
      ["tests/helpers.ts", "src/foo/helpers.ts"],
      ["tests/z.test.ts", "tests/a.test.ts", "src/foo/b.test.ts", "src/foo/a.test.ts"],
    );

    expect(Object.keys(map.tests)).toEqual([
      "src/foo/a.test.ts",
      "src/foo/b.test.ts",
      "tests/a.test.ts",
      "tests/z.test.ts",
    ]);
    expect(map.tests["tests/a.test.ts"]).toEqual(["tests/helpers.ts"]);
    expect(map.tests["src/foo/a.test.ts"]).toEqual(["src/foo/helpers.ts"]);
    expect(map.unused).toEqual([]);
  });

  it("sorts causes and unused paths with code-unit order", () => {
    const map = mapTestImpact(
      ["src/z_helpers.ts", "src/a_helpers.ts", "src/m_helpers.ts", "b/orphan.ts", "B/orphan.ts", "a/orphan.ts"],
      ["src/helpers_extra.test.ts"],
    );

    expect(map.tests).toEqual({
      "src/helpers_extra.test.ts": ["src/a_helpers.ts", "src/m_helpers.ts", "src/z_helpers.ts"],
    });
    expect(map.unused).toEqual(["B/orphan.ts", "a/orphan.ts", "b/orphan.ts"]);
  });

  it("sorts causes within one test", () => {
    const map = mapTestImpact(
      ["tests/z.ts", "tests/a.ts", "tests/m.ts"],
      ["tests/z.test.ts"],
    );

    expect(map.tests).toEqual({
      "tests/z.test.ts": ["tests/a.ts", "tests/m.ts", "tests/z.ts"],
    });
    expect(map.unused).toEqual([]);
  });

  it("returns the same result for permuted inputs", () => {
    const changed = [
      "src/foo.ts",
      "tests/render_helpers.ts",
      "README.md",
      "tests/index.ts",
      "src/orphan.ts",
      "lib/render_helpers.ts",
    ];
    const tests = [...candidateTests];

    const first = mapTestImpact(changed, tests);
    const second = mapTestImpact([...changed].reverse(), [...tests].reverse());

    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("does not mutate its inputs", () => {
    const changed = ["src/orphan.ts", "src/foo.ts", "tests/render.ts", "src/foo.ts"];
    const tests = ["tests/z.test.ts", "src/foo.test.ts", "tests/index.ts", "./src/foo.test.ts"];
    const changedSnapshot = JSON.stringify(changed);
    const testsSnapshot = JSON.stringify(tests);

    mapTestImpact(changed, tests);

    expect(JSON.stringify(changed)).toBe(changedSnapshot);
    expect(JSON.stringify(tests)).toBe(testsSnapshot);
  });

  it("keeps candidate keys and cause lists aligned in the exported type", () => {
    const map: TestImpactMap = mapTestImpact(["src/foo.ts"], ["src/foo.test.ts"]);

    expect(map.tests["src/foo.test.ts"]).toEqual(["src/foo.ts"]);
    expect(map.unused).toEqual([]);
  });
});
