import { describe, expect, it } from "vitest";
import { mapTestImpactFiles } from "../src/test_impact_file_mapper.js";

describe("mapTestImpactFiles", () => {
  it("selects tests by stem prefix across directories", () => {
    const result = mapTestImpactFiles(
      ["src/render.ts", "src/render_table.ts", "src/budget.ts"],
      ["tests/render.test.ts", "tests/budget.test.ts", "tests/owners.test.ts"],
    );
    expect(result).toEqual({
      tests: ["tests/budget.test.ts", "tests/render.test.ts"],
      reasons: {
        "tests/budget.test.ts": ["src/budget.ts"],
        "tests/render.test.ts": ["src/render.ts", "src/render_table.ts"],
      },
      unmatched: [],
    });
  });

  it("selects tests by directory, including nested directories", () => {
    const result = mapTestImpactFiles(
      ["src/foo/a.ts", "src/foo/deep/b.ts", "src/other/c.ts"],
      ["src/foo/widget.test.ts"],
    );
    expect(result.tests).toEqual(["src/foo/widget.test.ts"]);
    expect(result.reasons["src/foo/widget.test.ts"]).toEqual(["src/foo/a.ts", "src/foo/deep/b.ts"]);
    expect(result.unmatched).toEqual(["src/other/c.ts"]);
  });

  it("matches directories on whole segments only", () => {
    const result = mapTestImpactFiles(["src/foobar/a.ts"], ["src/foo/widget.test.ts"]);
    expect(result.tests).toEqual([]);
    expect(result.unmatched).toEqual(["src/foobar/a.ts"]);
  });

  it("does not select changed files in a parent directory by the directory rule", () => {
    const result = mapTestImpactFiles(["src/a.ts"], ["src/foo/widget.test.ts"]);
    expect(result.tests).toEqual([]);
    expect(result.unmatched).toEqual(["src/a.ts"]);
  });

  it("selects a test when the test file itself changed", () => {
    const result = mapTestImpactFiles(["test.ts"], ["test.ts"]);
    expect(result.tests).toEqual(["test.ts"]);
    expect(result.reasons).toEqual({ "test.ts": ["test.ts"] });
  });

  it("never selects root-level tests by directory", () => {
    const result = mapTestImpactFiles(["README.md", "src/x.ts"], ["smoke.test.ts"]);
    expect(result.tests).toEqual([]);
    expect(result.unmatched).toEqual(["README.md", "src/x.ts"]);
  });

  it("compares stems case-sensitively", () => {
    const result = mapTestImpactFiles(["src/Render.ts"], ["tests/render.test.ts"]);
    expect(result.tests).toEqual([]);
  });

  it("ignores stems of dot-files", () => {
    const result = mapTestImpactFiles(["config/.env", "src/.eslintrc.json"], ["tests/.hidden.test.ts"]);
    expect(result.tests).toEqual([]);
    expect(result.unmatched).toEqual(["config/.env", "src/.eslintrc.json"]);
  });

  it("does not let directory names contribute a stem", () => {
    const result = mapTestImpactFiles(["src/render/util.ts"], ["tests/render.test.ts"]);
    expect(result.tests).toEqual([]);
  });

  it("normalizes paths before comparing", () => {
    const result = mapTestImpactFiles(
      ["  .\\src\\render.ts  ", "/src//./x/../render.ts"],
      ["./tests/render.test.ts", "tests\\render.test.ts"],
    );
    expect(result).toEqual({
      tests: ["tests/render.test.ts"],
      reasons: { "tests/render.test.ts": ["src/render.ts"] },
      unmatched: [],
    });
  });

  it("ignores blank paths and paths escaping the repository root", () => {
    const result = mapTestImpactFiles(["", "   ", "../outside.ts", "a/../../b.ts"], ["", "../t.test.ts"]);
    expect(result).toEqual({ tests: [], reasons: {}, unmatched: [] });
  });

  it("returns an empty map for empty inputs", () => {
    expect(mapTestImpactFiles([], [])).toEqual({ tests: [], reasons: {}, unmatched: [] });
    expect(mapTestImpactFiles(["src/a.ts"], [])).toEqual({
      tests: [],
      reasons: {},
      unmatched: ["src/a.ts"],
    });
  });

  it("produces the same output regardless of input order", () => {
    const changed = ["src/z.ts", "src/render.ts", "tests/helpers/h.ts", "docs/readme.md"];
    const tests = ["tests/render.test.ts", "tests/helpers/z.test.ts", "tests/z.test.ts"];
    const forward = mapTestImpactFiles(changed, tests);
    const backward = mapTestImpactFiles([...changed].reverse(), [...tests].reverse());
    expect(backward).toEqual(forward);
    expect(Object.keys(forward.reasons)).toEqual(forward.tests);
    expect(forward.tests).toEqual(["tests/helpers/z.test.ts", "tests/render.test.ts", "tests/z.test.ts"]);
    // tests/helpers/h.ts sits below tests/, so it selects every test there.
    expect(forward.reasons["tests/render.test.ts"]).toEqual(["src/render.ts", "tests/helpers/h.ts"]);
    expect(forward.reasons["tests/z.test.ts"]).toEqual(["src/z.ts", "tests/helpers/h.ts"]);
    expect(forward.reasons["tests/helpers/z.test.ts"]).toEqual(["src/z.ts", "tests/helpers/h.ts"]);
    expect(forward.unmatched).toEqual(["docs/readme.md"]);
  });

  it("does not mutate its inputs", () => {
    const changed = ["src/b.ts", "src/a.ts"];
    const tests = ["tests/b.test.ts", "tests/a.test.ts"];
    mapTestImpactFiles(changed, tests);
    expect(changed).toEqual(["src/b.ts", "src/a.ts"]);
    expect(tests).toEqual(["tests/b.test.ts", "tests/a.test.ts"]);
  });
});
