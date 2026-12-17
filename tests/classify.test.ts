import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/classify.js";
import type {
  ClassificationResult,
  FailureCategory,
} from "../src/classify.js";

const CATEGORIES: readonly FailureCategory[] = [
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
  "env_flake",
  "timeout",
];

const EMPTY_RESULT: ClassificationResult = {
  category: "code_regression",
  confidence: 0,
  reasons: [],
  matchedLines: [],
};

function expectValidShape(result: ClassificationResult): void {
  expect(CATEGORIES).toContain(result.category);
  expect(Number.isFinite(result.confidence)).toBe(true);
  expect(result.confidence).toBeGreaterThanOrEqual(0);
  expect(result.confidence).toBeLessThanOrEqual(1);
  expect(Array.isArray(result.reasons)).toBe(true);
  expect(Array.isArray(result.matchedLines)).toBe(true);
  for (const reason of result.reasons) expect(typeof reason).toBe("string");
  for (const line of result.matchedLines) expect(typeof line).toBe("string");
}

describe("classifyFailure", () => {
  it("classifies vitest assertion failures as code regressions", () => {
    const log = [
      "\u001b[31mFAIL\u001b[0m tests/unit/math.test.ts > math > adds numbers",
      "AssertionError: expected 1 to be 2",
      " ❯ tests/unit/math.test.ts:10:15",
      "",
      " FAIL  tests/unit/math.test.ts > math > subtracts numbers",
      "AssertionError: expected 3 to be 4",
      " ❯ tests/unit/math.test.ts:20:15",
      "",
      " Test Files  1 failed (1)",
      "      Tests  2 failed (2)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("code_regression");
    expect(result.reasons.join(" ")).toMatch(/assertion/i);
    expect(result.matchedLines).toContain(
      "FAIL tests/unit/math.test.ts > math > adds numbers",
    );
    expect(result.matchedLines).toContain("AssertionError: expected 1 to be 2");
    expect(result.matchedLines).toContain("Tests  2 failed (2)");
    expectValidShape(result);
  });

  it("classifies jest failures as code regressions", () => {
    const log = [
      "FAIL tests/unit/string.test.ts",
      "  ● string utils › trims whitespace",
      "",
      '    Expected: "foo"',
      '    Received: " foo "',
      "",
      "      at Object.<anonymous> (tests/unit/string.test.ts:8:21)",
      "",
      "Test Suites: 1 failed, 1 total",
      "Tests:       1 failed, 1 total",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("code_regression");
    expect(result.matchedLines).toContain("FAIL tests/unit/string.test.ts");
    expect(result.matchedLines).toContain('Expected: "foo"');
    expect(result.matchedLines).toContain("Test Suites: 1 failed, 1 total");
  });

  it("classifies pytest, go, and cargo failures as code regressions", () => {
    const pytest = [
      "=================================== FAILURES ===================================",
      "__________________________________ test_add __________________________________",
      "",
      "    def test_add():",
      ">       assert add(1, 2) == 4",
      "E       assert 3 == 4",
      "",
      "tests/test_math.py:3: AssertionError",
      "=========================== short test summary info ============================",
      "FAILED tests/test_math.py::test_add - assert 3 == 4",
    ].join("\n");
    expect(classifyFailure(pytest).category).toBe("code_regression");

    const go = [
      "=== RUN   TestAdd",
      "--- FAIL: TestAdd (0.00s)",
      "    math_test.go:10: expected 1 + 2 to equal 4",
      "FAIL",
      "FAIL\texample.com/math\t0.012s",
    ].join("\n");
    expect(classifyFailure(go).category).toBe("code_regression");

    const cargo = [
      "running 1 test",
      "test tests::test_add ... FAILED",
      "---- tests::test_add stdout ----",
      "thread 'tests::test_add' panicked at src/math.rs:10:5:",
      "assertion `left == right` failed",
      "test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    expect(classifyFailure(cargo).category).toBe("code_regression");
  });

  it("classifies TypeScript compiler errors as type_or_lint", () => {
    const log = [
      "src/index.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/index.ts(11,5): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("type_or_lint");
    expect(result.reasons.join(" ")).toMatch(/TypeScript/i);
    expect(result.matchedLines).toEqual([
      "src/index.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/index.ts(11,5): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.",
    ]);
  });

  it("classifies ESLint stylish output as type_or_lint", () => {
    const log = [
      "/repo/src/index.js",
      "  1:10  error  'foo' is defined but never used  no-unused-vars",
      "  2:1   warning  Unexpected console statement  no-console",
      "",
      "✖ 2 problems (1 error, 1 warning)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("type_or_lint");
    expect(result.matchedLines).toContain(
      "1:10  error  'foo' is defined but never used  no-unused-vars",
    );
    expect(result.matchedLines).toContain("✖ 2 problems (1 error, 1 warning)");
  });

  it("classifies npm resolution failures as dependency_or_lockfile", () => {
    const log = [
      "npm error code ERESOLVE",
      "npm error ERESOLVE unable to resolve dependency tree",
      "npm error",
      "npm error While resolving: app@1.0.0",
      "npm error Found: react@18.2.0",
      "npm error Could not resolve dependency:",
      'npm error peer react@"^19.0.0" from some-lib@2.0.0',
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("dependency_or_lockfile");
    expect(result.reasons.join(" ")).toMatch(/dependenc/i);
    expect(result.matchedLines).toContain("npm error code ERESOLVE");
  });

  it("classifies lockfile drift as dependency_or_lockfile", () => {
    const log = [
      "npm ci can only install packages when your package.json and package-lock.json are in sync. Please update your lock file with `npm install` before continuing.",
      "npm error Missing: lodash@4.17.21 from lock file",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("dependency_or_lockfile");
    expect(result.matchedLines).toContain(
      "npm error Missing: lodash@4.17.21 from lock file",
    );
  });

  it("classifies unresolved modules as dependency_or_lockfile", () => {
    const log = [
      "Error: Cannot find module 'express'",
      "Require stack:",
      "- /app/index.js",
      "    at Function.Module._resolveFilename (node:internal/modules/cjs/loader:1140:15)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("dependency_or_lockfile");
    expect(result.matchedLines).toContain("Error: Cannot find module 'express'");
  });

  it("classifies Python import errors as dependency_or_lockfile", () => {
    const log = [
      "Traceback (most recent call last):",
      '  File "tests/test_app.py", line 1, in <module>',
      "    import requests",
      "ModuleNotFoundError: No module named 'requests'",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("dependency_or_lockfile");
    expect(result.matchedLines).toContain(
      "ModuleNotFoundError: No module named 'requests'",
    );
  });

  it("classifies connection failures as env_flake", () => {
    const log = [
      "Error: connect ECONNREFUSED 127.0.0.1:5432",
      "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1161:16)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("env_flake");
    expect(result.reasons.join(" ")).toMatch(/network|connection/i);
    expect(result.matchedLines).toContain(
      "Error: connect ECONNREFUSED 127.0.0.1:5432",
    );
  });

  it("classifies DNS failures as env_flake", () => {
    const log = [
      "npm error code ENOTFOUND",
      "npm error syscall getaddrinfo",
      "npm error errno ENOTFOUND",
      "npm error network request to https://registry.npmjs.org/foo failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
    ].join("\n");

    expect(classifyFailure(log).category).toBe("env_flake");
  });

  it("classifies out-of-memory kills as env_flake", () => {
    const log = [
      "<--- Last few GCs --->",
      "FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory",
      "Aborted (core dumped)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("env_flake");
    expect(result.reasons.join(" ")).toMatch(/memory/i);
  });

  it("classifies vitest timeouts as timeout even with failure summaries", () => {
    const log = [
      " FAIL  tests/slow.test.ts > slow test",
      "Error: Test timed out in 5000ms.",
      " ❯ tests/slow.test.ts:5:9",
      "",
      " Test Files  1 failed (1)",
      "      Tests  1 failed (1)",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("timeout");
    expect(result.matchedLines).toContain("Error: Test timed out in 5000ms.");
  });

  it("classifies jest async timeouts as timeout", () => {
    const log = [
      "  ● Timeout",
      "",
      "    Timeout - Async callback was not invoked within the 5000ms timeout.",
      "",
      "  ● suite › test",
    ].join("\n");

    expect(classifyFailure(log).category).toBe("timeout");
  });

  it("classifies CI job time limits as timeout", () => {
    const log = [
      "The job running on runner GitHub Actions 2 has exceeded the maximum execution time of 360 minutes.",
      "The operation was canceled.",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("timeout");
    expect(result.reasons.join(" ")).toMatch(/execution time|canceled/i);
  });

  it("classifies pytest-timeout failures as timeout", () => {
    const log = [
      "=================================== FAILURES ===================================",
      "__________________________________ test_slow _________________________________",
      "",
      "tests/test_slow.py:10: in test_slow",
      "    time.sleep(2)",
      "E           Failed: Timeout >1.0s",
      "=========================== short test summary info ============================",
      "FAILED tests/test_slow.py::test_slow - Failed: Timeout >1.0s",
    ].join("\n");

    const result = classifyFailure(log);

    expect(result.category).toBe("timeout");
    expect(result.matchedLines).toContain("E           Failed: Timeout >1.0s");
  });

  it("returns a safe deterministic result for empty and whitespace input", () => {
    expect(classifyFailure("")).toEqual(EMPTY_RESULT);
    expect(classifyFailure("  \n\n\t\n")).toEqual(EMPTY_RESULT);
    expect(classifyFailure("\u001b[31m\u001b[0m")).toEqual(EMPTY_RESULT);
  });

  it("returns a safe deterministic result for non-string runtime input", () => {
    expect(classifyFailure(null as unknown as string)).toEqual(EMPTY_RESULT);
    expect(classifyFailure(undefined as unknown as string)).toEqual(EMPTY_RESULT);
    expect(classifyFailure(42 as unknown as string)).toEqual(EMPTY_RESULT);
    expect(classifyFailure({} as unknown as string)).toEqual(EMPTY_RESULT);
    expect(classifyFailure(Symbol("log") as unknown as string)).toEqual(
      EMPTY_RESULT,
    );
    expect(classifyFailure(1n as unknown as string)).toEqual(EMPTY_RESULT);
  });

  it("falls back to a zero-confidence code regression for unknown logs", () => {
    const result = classifyFailure(
      "hello world\nthis log has no known failure signature",
    );

    expect(result).toEqual(EMPTY_RESULT);
  });

  it("is deterministic across repeated calls", () => {
    const log = [
      "npm error code ERESOLVE",
      "npm error ERESOLVE unable to resolve dependency tree",
      "npm error peer react@\"^19.0.0\" from some-lib@2.0.0",
    ].join("\n");

    const first = classifyFailure(log);
    const second = classifyFailure(log);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.reasons).not.toBe(second.reasons);
    expect(first.matchedLines).not.toBe(second.matchedLines);
  });

  it("normalizes ANSI escapes and CRLF before matching", () => {
    const log =
      "\u001b[31mFAIL\u001b[0m tests/foo.test.ts > foo\r\nAssertionError: expected 1 to be 2\r\n";

    const result = classifyFailure(log);

    expect(result.category).toBe("code_regression");
    expect(result.matchedLines).toContain("FAIL tests/foo.test.ts > foo");
    expect(result.matchedLines).toContain("AssertionError: expected 1 to be 2");
  });

  it("handles long logs and keeps the matching line", () => {
    const log =
      "ordinary passing output line\n".repeat(20_000) +
      "Error: Test timed out in 1000ms\n";

    const result = classifyFailure(log);

    expect(result.category).toBe("timeout");
    expect(result.matchedLines).toEqual([
      "Error: Test timed out in 1000ms",
    ]);
    expectValidShape(result);
  });

  it("keeps confidence within [0, 1] for every category", () => {
    const logs = [
      "AssertionError: expected true to be false",
      "error TS2304: Cannot find name 'missing'.",
      "npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve dependency tree",
      "Error: connect ECONNREFUSED 127.0.0.1:5432",
      "Error: Test timed out in 5000ms.",
    ];

    for (const log of logs) {
      const result = classifyFailure(log);
      expectValidShape(result);
      expect(result.confidence).toBeGreaterThan(0);
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.matchedLines.length).toBeGreaterThan(0);
    }
  });
});