import { describe, expect, it } from "vitest";
import {
  explainFilter,
  filterFailures,
  matchesGlob,
  type FilterableFinding,
} from "../src/filter.js";

function finding(overrides: Partial<FilterableFinding> = {}): FilterableFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 1,
    testName: "a",
    summary: "boom",
    ...overrides,
  };
}

const failures: FilterableFinding[] = [
  finding({ file: "tests/a.test.ts", testName: "a" }),
  finding({ ecosystem: "pytest", file: "py/test_b.py", testName: "test_b", severity: "warning" }),
  finding({ ecosystem: "tsc", file: "src/c.ts", testName: null, summary: "TS2322", severity: "error" }),
  finding({ ecosystem: "eslint", file: "src/d.ts", testName: null, summary: "no-unused-vars", severity: "info" }),
  finding({ ecosystem: "unknown", file: null, line: null, testName: null, summary: "crash" }),
];

function files(result: FilterableFinding[]): (string | null)[] {
  return result.map((f) => f.file);
}

describe("matchesGlob", () => {
  it("matches basename globs at any depth", () => {
    expect(matchesGlob("tests/deep/a.test.ts", "*.test.ts")).toBe(true);
    expect(matchesGlob("a.test.ts", "*.test.ts")).toBe(true);
    expect(matchesGlob("src/a.ts", "*.test.ts")).toBe(false);
  });

  it("anchors globs containing a slash to the whole path", () => {
    expect(matchesGlob("src/a.ts", "src/*.ts")).toBe(true);
    expect(matchesGlob("src/nested/a.ts", "src/*.ts")).toBe(false);
    expect(matchesGlob("lib/src/a.ts", "src/*.ts")).toBe(false);
  });

  it("supports ** for any number of segments and ? for one character", () => {
    expect(matchesGlob("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("src/x/y/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("src/x/y/a.ts", "src/**")).toBe(true);
    expect(matchesGlob("a/b/c.ts", "**/c.ts")).toBe(true);
    expect(matchesGlob("a1.ts", "a?.ts")).toBe(true);
    expect(matchesGlob("a12.ts", "a?.ts")).toBe(false);
  });

  it("normalizes backslashes and leading ./ or / and escapes regex characters", () => {
    expect(matchesGlob(".\\src\\a.ts", "src/*.ts")).toBe(true);
    expect(matchesGlob("src/a.ts", "/src/*.ts")).toBe(true);
    expect(matchesGlob("src/a+b.ts", "src/a+b.ts")).toBe(true);
    expect(matchesGlob("src/aab.ts", "src/a+b.ts")).toBe(false);
    expect(matchesGlob("", "*")).toBe(false);
  });
});

describe("filterFailures", () => {
  it("returns every finding in input order when criteria are empty", () => {
    expect(filterFailures(failures, {})).toEqual(failures);
    expect(filterFailures(failures)).toEqual(failures);
  });

  it("returns an empty array for empty input", () => {
    expect(filterFailures([], { include: ["**"] })).toEqual([]);
  });

  it("keeps only files matching an include pattern and drops findings without a file", () => {
    expect(files(filterFailures(failures, { include: ["src/**"] }))).toEqual([
      "src/c.ts",
      "src/d.ts",
    ]);
    expect(files(filterFailures(failures, { include: ["*.py", "*.test.ts"] }))).toEqual([
      "tests/a.test.ts",
      "py/test_b.py",
    ]);
  });

  it("drops files matching an exclude pattern but keeps findings without a file", () => {
    expect(files(filterFailures(failures, { exclude: ["src/**"] }))).toEqual([
      "tests/a.test.ts",
      "py/test_b.py",
      null,
    ]);
  });

  it("lets exclude patterns win over include patterns", () => {
    const result = filterFailures(failures, { include: ["src/**"], exclude: ["d.ts"] });
    expect(files(result)).toEqual(["src/c.ts"]);
  });

  it("applies a severity threshold, treating missing severity as error", () => {
    expect(files(filterFailures(failures, { minSeverity: "error" }))).toEqual([
      "tests/a.test.ts",
      "src/c.ts",
      null,
    ]);
    expect(files(filterFailures(failures, { minSeverity: "warning" }))).toEqual([
      "tests/a.test.ts",
      "py/test_b.py",
      "src/c.ts",
      null,
    ]);
    expect(filterFailures(failures, { minSeverity: "info" })).toEqual(failures);
  });

  it("filters by ecosystem", () => {
    const result = filterFailures(failures, { ecosystems: ["tsc", "eslint"] });
    expect(result.map((f) => f.ecosystem)).toEqual(["tsc", "eslint"]);
    expect(filterFailures(failures, { ecosystems: [] })).toEqual(failures);
  });

  it("drops findings matched by ignore rules", () => {
    const result = filterFailures(failures, {
      ignore: [
        { file: "py/**", reason: "python suite is quarantined" },
        { ecosystem: "eslint", summaryIncludes: "unused", reason: "lint noise" },
      ],
    });
    expect(files(result)).toEqual(["tests/a.test.ts", "src/c.ts", null]);
  });

  it("requires every condition of an ignore rule to match", () => {
    const result = filterFailures(failures, {
      ignore: [{ ecosystem: "vitest", testName: "other", reason: "nope" }],
    });
    expect(result).toEqual(failures);
  });

  it("never matches an ignore rule without conditions", () => {
    expect(filterFailures(failures, { ignore: [{ reason: "everything" }] })).toEqual(failures);
  });

  it("does not match file-based ignore rules against findings without a file", () => {
    const result = filterFailures(failures, { ignore: [{ file: "**", reason: "all files" }] });
    expect(files(result)).toEqual([null]);
  });

  it("combines all criteria", () => {
    const result = filterFailures(failures, {
      include: ["**/*.ts"],
      exclude: ["*.test.ts"],
      minSeverity: "warning",
      ecosystems: ["vitest", "tsc", "eslint"],
      ignore: [{ summaryIncludes: "nothing-matches", reason: "unused" }],
    });
    expect(files(result)).toEqual(["src/c.ts"]);
  });

  it("does not mutate its inputs and returns the original finding objects", () => {
    const input = [finding(), finding({ file: "src/x.ts" })];
    const snapshot = JSON.parse(JSON.stringify(input));
    const criteria = { include: ["src/**"] };
    const result = filterFailures(input, criteria);
    expect(result[0]).toBe(input[1]);
    expect(input).toEqual(snapshot);
    expect(criteria).toEqual({ include: ["src/**"] });
  });

  it("is deterministic across repeated calls", () => {
    const criteria = { exclude: ["src/d.ts"], minSeverity: "warning" as const };
    expect(filterFailures(failures, criteria)).toEqual(filterFailures(failures, criteria));
  });
});

describe("explainFilter", () => {
  it("explains each exclusion with its input index", () => {
    const result = explainFilter(failures, {
      ecosystems: ["vitest", "pytest", "tsc", "eslint"],
      minSeverity: "warning",
      exclude: ["py/*"],
      ignore: [{ id: "tsc-known", ecosystem: "tsc", reason: "tracked in #42" }],
    });

    expect(files(result.kept)).toEqual(["tests/a.test.ts"]);
    expect(result.excluded.map(({ index, reason }) => ({ index, reason }))).toEqual([
      { index: 1, reason: 'file "py/test_b.py" matches exclude pattern "py/*"' },
      { index: 2, reason: 'ignored by rule "tsc-known": tracked in #42' },
      { index: 3, reason: 'severity "info" is below minimum "warning"' },
      { index: 4, reason: 'ecosystem "unknown" is not one of: vitest, pytest, tsc, eslint' },
    ]);
    expect(result.excluded[0].finding).toBe(failures[1]);
  });

  it("explains include misses, including findings without a file", () => {
    const result = explainFilter(failures, { include: ["tests/**"] });
    expect(result.excluded.map((e) => e.reason)).toEqual([
      'file "py/test_b.py" matches no include pattern',
      'file "src/c.ts" matches no include pattern',
      'file "src/d.ts" matches no include pattern',
      "finding has no file to match include patterns",
    ]);
  });

  it("reports the first matching exclude pattern and ignore rule", () => {
    const result = explainFilter([finding({ file: "src/a.ts" })], {
      exclude: ["*.ts", "src/**"],
    });
    expect(result.excluded[0].reason).toBe('file "src/a.ts" matches exclude pattern "*.ts"');

    const ignored = explainFilter([finding()], {
      ignore: [
        { testName: "b", reason: "first" },
        { testName: "a", reason: "second" },
        { summaryIncludes: "boom", reason: "third" },
      ],
    });
    expect(ignored.excluded[0].reason).toBe('ignored by rule "2": second');
  });

  it("returns empty lists for empty input", () => {
    expect(explainFilter([], { minSeverity: "error" })).toEqual({ kept: [], excluded: [] });
  });
});
