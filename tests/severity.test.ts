import { describe, expect, it } from "vitest";
import {
  rankFailureSeverity,
  SEVERITY_BASE_SCORE,
  SEVERITY_ORDER,
  sortFailuresBySeverity,
} from "../src/severity.js";
import type { FailureFinding } from "../src/types.js";

function finding(overrides: Partial<FailureFinding>): FailureFinding {
  return {
    ecosystem: "unknown",
    file: null,
    line: null,
    testName: null,
    summary: "",
    ...overrides,
  };
}

describe("severity constants", () => {
  it("exposes the exact severity order and base scores", () => {
    expect(SEVERITY_ORDER).toEqual([
      "build",
      "security",
      "type",
      "test",
      "lint",
      "unknown",
    ]);
    expect(SEVERITY_BASE_SCORE).toEqual({
      build: 500,
      security: 400,
      type: 300,
      test: 200,
      lint: 100,
      unknown: 0,
    });

    for (let index = 1; index < SEVERITY_ORDER.length; index += 1) {
      const previous = SEVERITY_ORDER[index - 1];
      const current = SEVERITY_ORDER[index];
      expect(SEVERITY_BASE_SCORE[previous]).toBeGreaterThan(
        SEVERITY_BASE_SCORE[current],
      );
    }
  });
});

describe("rankFailureSeverity", () => {
  it("ranks build failures", () => {
    const npmBuild = rankFailureSeverity(
      finding({ summary: "npm run build failed: webpack compiled with errors" }),
    );
    expect(npmBuild.category).toBe("build");
    expect(npmBuild.score).toBeGreaterThanOrEqual(500);
    expect(npmBuild.reasons.length).toBeGreaterThan(0);

    const compilation = rankFailureSeverity(
      finding({ summary: "Failed to compile: Cannot find module 'x'" }),
    );
    expect(compilation.category).toBe("build");
  });

  it("ranks security failures", () => {
    const advisory = rankFailureSeverity(
      finding({
        summary:
          "lodash vulnerability CVE-2021-23337 (GHSA-35jh-r3h4-6jhm) found by npm audit",
      }),
    );
    expect(advisory.category).toBe("security");

    const codeql = rankFailureSeverity(
      finding({ summary: "CodeQL detected SQL injection" }),
    );
    expect(codeql.category).toBe("security");
  });

  it("ranks type failures", () => {
    const tsc = rankFailureSeverity(
      finding({
        ecosystem: "tsc",
        summary:
          "src/index.ts: error TS2322: Type 'string' is not assignable to type 'number'.",
      }),
    );
    expect(tsc.category).toBe("type");

    const mypy = rankFailureSeverity(
      finding({ summary: "mypy: incompatible types in assignment" }),
    );
    expect(mypy.category).toBe("type");
  });

  it("ranks test failures", () => {
    const vitest = rankFailureSeverity(
      finding({
        ecosystem: "vitest",
        summary: "FAIL tests/math.test.ts > adds > AssertionError: expected 1 to be 2",
      }),
    );
    expect(vitest.category).toBe("test");

    const pytest = rankFailureSeverity(
      finding({
        ecosystem: "pytest",
        summary: "FAILED tests/test_math.py::test_add - assert 1 == 2",
      }),
    );
    expect(pytest.category).toBe("test");
  });

  it("ranks lint failures", () => {
    const eslint = rankFailureSeverity(
      finding({
        ecosystem: "eslint",
        summary:
          "src/foo.ts: 10:5 error 'x' is defined but never used no-unused-vars",
      }),
    );
    expect(eslint.category).toBe("lint");

    const codeStyle = rankFailureSeverity(
      finding({ summary: "Code style issues found in src/foo.ts" }),
    );
    expect(codeStyle.category).toBe("lint");
  });

  it("returns an unranked result when no signals are present", () => {
    const result = rankFailureSeverity(
      finding({ summary: "something entirely unexpected" }),
    );

    expect(result.category).toBe("unknown");
    expect(result.score).toBe(0);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("uses strong text signals to override the ecosystem baseline", () => {
    const testFailure = rankFailureSeverity(
      finding({
        ecosystem: "vitest",
        testName: "security checks should reject malicious input",
        summary: "AssertionError: expected true to be false",
      }),
    );
    expect(testFailure.category).toBe("test");

    const buildFailure = rankFailureSeverity(
      finding({
        ecosystem: "vitest",
        summary: "Failed to compile: Cannot find module 'x'",
      }),
    );
    expect(buildFailure.category).toBe("build");
    expect(buildFailure.reasons[0]).toMatch(/vitest/);
  });

  it("does not use file paths as classification text", () => {
    const result = rankFailureSeverity(
      finding({
        ecosystem: "tsc",
        file: "src/security.ts",
        summary:
          "src/security.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
      }),
    );

    expect(result.category).toBe("type");
  });

  it("is deterministic and returns fresh reason arrays", () => {
    const failure = finding({
      ecosystem: "tsc",
      file: "src/index.ts",
      line: 4,
      testName: "type check",
      summary: "error TS2322: Type 'string' is not assignable to type 'number'.",
    });
    const snapshot = { ...failure };

    const first = rankFailureSeverity(failure);
    const second = rankFailureSeverity(failure);

    expect(first).toEqual(second);
    expect(first.reasons).not.toBe(second.reasons);
    expect(failure).toEqual(snapshot);
  });

  it("handles null and empty fields", () => {
    const typeFailure = rankFailureSeverity(
      finding({ testName: null, file: null, summary: "error TS1005" }),
    );
    expect(typeFailure.category).toBe("type");

    const ecosystemOnly = rankFailureSeverity(
      finding({ ecosystem: "vitest", summary: "" }),
    );
    expect(ecosystemOnly.category).toBe("test");
    expect(ecosystemOnly.reasons).toHaveLength(1);
  });

  it("rejects invalid input", () => {
    expect(() =>
      rankFailureSeverity(null as unknown as FailureFinding),
    ).toThrow(TypeError);
    expect(() =>
      rankFailureSeverity(null as unknown as FailureFinding),
    ).toThrow("failure must be a FailureFinding object");
  });
});

describe("sortFailuresBySeverity", () => {
  it("sorts one finding per category by descending severity", () => {
    const build = finding({
      summary: "npm run build failed: webpack error",
    });
    const security = finding({
      summary: "npm audit reports a critical severity vulnerability CVE-2024-12345",
    });
    const type = finding({
      ecosystem: "tsc",
      summary: "error TS2322: Type 'string' is not assignable to type 'number'",
    });
    const test = finding({
      ecosystem: "vitest",
      summary: "FAIL tests/a.test.ts > x > AssertionError: expected 1 to be 2",
    });
    const lint = finding({
      ecosystem: "eslint",
      summary: "eslint: 3 problems (3 errors, 0 warnings)",
    });
    const unknown = finding({ summary: "mystery" });

    const result = sortFailuresBySeverity([
      test,
      unknown,
      lint,
      type,
      security,
      build,
    ]);

    expect(
      result.map((failure) => rankFailureSeverity(failure).category),
    ).toEqual(["build", "security", "type", "test", "lint", "unknown"]);
  });

  it("breaks equal-score ties by file, line, and summary", () => {
    const bLine2 = finding({
      ecosystem: "vitest",
      file: "b.ts",
      line: 2,
      summary: "FAIL b > AssertionError: expected 1 to be 2",
    });
    const aLine10 = finding({
      ecosystem: "vitest",
      file: "a.ts",
      line: 10,
      summary: "FAIL c > AssertionError: expected 1 to be 2",
    });
    const aLine5LaterSummary = finding({
      ecosystem: "vitest",
      file: "a.ts",
      line: 5,
      summary: "FAIL b > AssertionError: expected 1 to be 2",
    });
    const aLine5EarlierSummary = finding({
      ecosystem: "vitest",
      file: "a.ts",
      line: 5,
      summary: "FAIL a > AssertionError: expected 1 to be 2",
    });

    const result = sortFailuresBySeverity([
      bLine2,
      aLine10,
      aLine5LaterSummary,
      aLine5EarlierSummary,
    ]);

    expect(result).toEqual([
      aLine5EarlierSummary,
      aLine5LaterSummary,
      aLine10,
      bLine2,
    ]);
  });

  it("does not mutate the input array", () => {
    const input = [
      finding({ summary: "mystery" }),
      finding({ summary: "npm run build failed: webpack error" }),
    ];
    const snapshot = [...input];

    const result = sortFailuresBySeverity(input);

    expect(input).toEqual(snapshot);
    expect(result).not.toBe(input);
  });

  it("handles empty and single-element inputs", () => {
    expect(sortFailuresBySeverity([])).toEqual([]);

    const single = finding({ summary: "error TS1005" });
    const input = [single];
    const result = sortFailuresBySeverity(input);

    expect(result).toEqual([single]);
    expect(result).not.toBe(input);
  });

  it("keeps exact duplicates in their original order", () => {
    const first = finding({
      ecosystem: "jest",
      file: "same.ts",
      line: 1,
      testName: "same test",
      summary: "FAIL same > AssertionError: expected 1 to be 2",
    });
    const second: FailureFinding = { ...first };

    const result = sortFailuresBySeverity([first, second]);

    expect(result[0]).toBe(first);
    expect(result[1]).toBe(second);
  });

  it("accepts a readonly input array", () => {
    const input: readonly FailureFinding[] = [
      finding({
        ecosystem: "vitest",
        summary: "FAIL a > AssertionError: expected 1 to be 2",
      }),
      finding({ summary: "npm run build failed: webpack error" }),
    ];

    const result = sortFailuresBySeverity(input);

    expect(
      result.map((failure) => rankFailureSeverity(failure).category),
    ).toEqual(["build", "test"]);
  });
});