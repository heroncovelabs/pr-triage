import { describe, expect, it } from "vitest";
import {
  DEFAULT_FULL_SUITE_PATTERNS,
  explainSelection,
  selectAffectedTests,
} from "../src/test_impact_selector.js";
import type { ImpactGraph } from "../src/test_impact_selector.js";

const graph: ImpactGraph = {
  testTargets: [
    "tests/parsers.test.ts",
    "tests/render.test.ts",
    "tests/smoke.test.ts",
    "tests/docs.test.ts",
  ],
  imports: {
    "tests/parsers.test.ts": ["src/parsers.ts"],
    "tests/render.test.ts": ["src/render.ts"],
    "tests/smoke.test.ts": ["src/index.ts"],
    "src/index.ts": ["src/render.ts", "src/parsers.ts"],
    "src/render.ts": ["src/types.ts"],
    "src/parsers.ts": ["src/types.ts", "src/util.ts"],
  },
  ownership: {
    "tests/docs.test.ts": ["docs/", "README.md"],
  },
};

const smokeTargets = ["tests/smoke.test.ts"];

describe("selectAffectedTests", () => {
  it("selects only the tests that transitively import a changed leaf module", () => {
    const selection = selectAffectedTests(["src/util.ts"], graph);

    expect(selection).toEqual({
      fullSuite: false,
      targets: ["tests/parsers.test.ts", "tests/smoke.test.ts"],
      smokeTargets: [],
      fullSuiteTriggers: [],
      reasons: {
        "tests/parsers.test.ts": ["src/util.ts"],
        "tests/smoke.test.ts": ["src/util.ts"],
      },
      unmappedFiles: [],
    });
  });

  it("selects every dependent test of a shared module", () => {
    const selection = selectAffectedTests(["src/types.ts"], graph);

    expect(selection.targets).toEqual([
      "tests/parsers.test.ts",
      "tests/render.test.ts",
      "tests/smoke.test.ts",
    ]);
  });

  it("selects a changed test target itself", () => {
    const selection = selectAffectedTests(["tests/render.test.ts"], graph);

    expect(selection.targets).toEqual(["tests/render.test.ts"]);
    expect(selection.reasons).toEqual({ "tests/render.test.ts": ["tests/render.test.ts"] });
  });

  it("always includes smoke targets, even when nothing is affected", () => {
    const selection = selectAffectedTests([], graph, { smokeTargets });

    expect(selection.fullSuite).toBe(false);
    expect(selection.targets).toEqual(["tests/smoke.test.ts"]);
    expect(selection.smokeTargets).toEqual(["tests/smoke.test.ts"]);
    expect(selection.reasons).toEqual({});
  });

  it("merges smoke targets with affected targets without duplicates", () => {
    const selection = selectAffectedTests(["src/render.ts"], graph, { smokeTargets });

    expect(selection.targets).toEqual(["tests/render.test.ts", "tests/smoke.test.ts"]);
  });

  it("selects targets through directory and file ownership", () => {
    const selection = selectAffectedTests(["docs/guide/intro.md", "README.md"], graph);

    expect(selection.targets).toEqual(["tests/docs.test.ts"]);
    expect(selection.reasons).toEqual({
      "tests/docs.test.ts": ["README.md", "docs/guide/intro.md"],
    });
  });

  it("does not treat a file-ownership entry as a prefix", () => {
    const selection = selectAffectedTests(["README.md.bak", "docsite/index.md"], graph);

    expect(selection.targets).toEqual([]);
    expect(selection.unmappedFiles).toEqual(["README.md.bak", "docsite/index.md"]);
  });

  it("reports changed files that reach no test as unmapped", () => {
    const selection = selectAffectedTests(["src/orphan.ts", "tests/render.test.ts"], graph);

    expect(selection.targets).toEqual(["tests/render.test.ts"]);
    expect(selection.unmappedFiles).toEqual(["src/orphan.ts"]);
  });

  it("ignores importers that are not registered test targets", () => {
    const selection = selectAffectedTests(["src/index.ts"], {
      testTargets: [],
      imports: { "src/cli.ts": ["src/index.ts"] },
    });

    expect(selection.targets).toEqual([]);
    expect(selection.unmappedFiles).toEqual(["src/index.ts"]);
  });

  it("aggregates and sorts reasons across multiple changed files", () => {
    const selection = selectAffectedTests(["src/util.ts", "src/parsers.ts", "src/util.ts"], graph);

    expect(selection.reasons["tests/parsers.test.ts"]).toEqual(["src/parsers.ts", "src/util.ts"]);
    expect(selection.reasons["tests/smoke.test.ts"]).toEqual(["src/parsers.ts", "src/util.ts"]);
  });

  it("terminates on import cycles", () => {
    const cyclic: ImpactGraph = {
      testTargets: ["tests/a.test.ts"],
      imports: {
        "tests/a.test.ts": ["src/a.ts"],
        "src/a.ts": ["src/b.ts"],
        "src/b.ts": ["src/a.ts"],
      },
    };

    expect(selectAffectedTests(["src/b.ts"], cyclic).targets).toEqual(["tests/a.test.ts"]);
  });

  it("normalizes path separators, leading ./ and duplicate slashes", () => {
    const selection = selectAffectedTests(
      ["./src\\util.ts", "  docs//a.md  ", ""],
      {
        testTargets: ["./tests/parsers.test.ts", "tests/docs.test.ts"],
        imports: { "tests\\parsers.test.ts": ["./src/util.ts"] },
        ownership: { "./tests/docs.test.ts": ["/docs/"] },
      },
    );

    expect(selection.targets).toEqual(["tests/docs.test.ts", "tests/parsers.test.ts"]);
    expect(selection.unmappedFiles).toEqual([]);
  });

  it("works with a graph that has no imports or ownership", () => {
    const selection = selectAffectedTests(["src/a.ts"], { testTargets: ["tests/a.test.ts"] });

    expect(selection.targets).toEqual([]);
    expect(selection.unmappedFiles).toEqual(["src/a.ts"]);
  });
});

describe("full suite fallback", () => {
  it("runs every target plus smoke targets when a lockfile changes", () => {
    const selection = selectAffectedTests(["src/util.ts", "package-lock.json"], graph, {
      smokeTargets: ["tests/extra-smoke.test.ts"],
    });

    expect(selection).toEqual({
      fullSuite: true,
      targets: [
        "tests/docs.test.ts",
        "tests/extra-smoke.test.ts",
        "tests/parsers.test.ts",
        "tests/render.test.ts",
        "tests/smoke.test.ts",
      ],
      smokeTargets: ["tests/extra-smoke.test.ts"],
      fullSuiteTriggers: ["package-lock.json"],
      reasons: {},
      unmappedFiles: [],
    });
  });

  it.each([
    "package.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "tsconfig.build.json",
    "vitest.config.ts",
    "packages/app/package.json",
  ])("treats %s as a full-suite trigger by default", (file) => {
    const selection = selectAffectedTests([file], graph);

    expect(selection.fullSuite).toBe(true);
    expect(selection.fullSuiteTriggers).toEqual([file]);
  });

  it("does not trigger on files that merely resemble config names", () => {
    const selection = selectAffectedTests(["src/package.json.ts", "docs/tsconfig.md"], graph);

    expect(selection.fullSuite).toBe(false);
  });

  it("lists every trigger in sorted order", () => {
    const selection = selectAffectedTests(["yarn.lock", "package.json", "yarn.lock"], graph);

    expect(selection.fullSuiteTriggers).toEqual(["package.json", "yarn.lock"]);
  });

  it("honours custom patterns, including path-anchored ones", () => {
    const options = { fullSuitePatterns: [".github/workflows/*.yml", "Makefile"] };

    expect(selectAffectedTests([".github/workflows/ci.yml"], graph, options).fullSuite).toBe(true);
    expect(selectAffectedTests(["build/Makefile"], graph, options).fullSuite).toBe(true);
    expect(selectAffectedTests(["nested/.github/workflows/ci.yml"], graph, options).fullSuite)
      .toBe(false);
    expect(selectAffectedTests(["package-lock.json"], graph, options).fullSuite).toBe(false);
  });

  it("can disable the fallback with an empty pattern list", () => {
    const selection = selectAffectedTests(["package.json"], graph, { fullSuitePatterns: [] });

    expect(selection.fullSuite).toBe(false);
    expect(selection.unmappedFiles).toEqual(["package.json"]);
  });

  it("exposes the default patterns", () => {
    expect(DEFAULT_FULL_SUITE_PATTERNS).toContain("package-lock.json");
    expect(DEFAULT_FULL_SUITE_PATTERNS).toContain("tsconfig*.json");
  });
});

describe("determinism", () => {
  it("produces identical output regardless of input order and does not mutate inputs", () => {
    const changed = ["src/types.ts", "README.md", "src/orphan.ts"];
    const snapshot = JSON.stringify({ changed, graph });

    const first = selectAffectedTests(changed, graph, { smokeTargets });
    const second = selectAffectedTests([...changed].reverse(), graph, { smokeTargets });

    expect(second).toEqual(first);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify({ changed, graph })).toBe(snapshot);
  });
});

describe("explainSelection", () => {
  it("explains a targeted selection with reasons, smoke markers and unmapped files", () => {
    const selection = selectAffectedTests(["src/render.ts", "src/orphan.ts"], graph, {
      smokeTargets,
    });

    expect(explainSelection(selection)).toBe(
      [
        "Selected 2 target(s):",
        "- tests/render.test.ts (affected by src/render.ts)",
        "- tests/smoke.test.ts (affected by src/render.ts; smoke)",
        "Unmapped changes: src/orphan.ts",
        "",
      ].join("\n"),
    );
  });

  it("marks smoke-only targets", () => {
    const selection = selectAffectedTests([], graph, { smokeTargets });

    expect(explainSelection(selection)).toBe(
      "Selected 1 target(s):\n- tests/smoke.test.ts (smoke)\n",
    );
  });

  it("explains an empty selection", () => {
    expect(explainSelection(selectAffectedTests([], graph))).toBe("Selected 0 target(s):\n");
  });

  it("explains a full-suite fallback with its triggers", () => {
    const selection = selectAffectedTests(["yarn.lock", "tsconfig.json"], graph);

    expect(explainSelection(selection)).toBe(
      "Full suite: 4 target(s)\nTriggered by: tsconfig.json, yarn.lock\n",
    );
  });
});
