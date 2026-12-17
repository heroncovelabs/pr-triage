import { describe, expect, it } from "vitest";
import { parseCiLog } from "../src/index.js";
import type { ParsedFailure } from "../src/index.js";

describe("parseCiLog", () => {
  it("parses vitest failures and strips ANSI escapes", () => {
    const log = [
      "\u001b[31m FAIL \u001b[0m tests/unit/math.test.ts > math > adds numbers",
      "AssertionError: expected 1 to be 2",
      " ❯ tests/unit/math.test.ts:10:15",
      "",
      " FAIL  tests/unit/math.test.ts > math > subtracts numbers",
      "AssertionError: expected 3 to be 4",
      " ❯ tests/unit/math.test.ts:20:15",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "vitest",
        filePath: "tests/unit/math.test.ts",
        testName: "math > adds numbers",
        message: "AssertionError: expected 1 to be 2",
      },
      {
        runner: "vitest",
        filePath: "tests/unit/math.test.ts",
        testName: "math > subtracts numbers",
        message: "AssertionError: expected 3 to be 4",
      },
    ]);
  });

  it("parses jest failures with file attribution", () => {
    const log = [
      "FAIL tests/unit/string.test.ts",
      "  ● string utils › trims whitespace",
      "",
      '    Expected: "foo"',
      '    Received: " foo "',
      "",
      "      at Object.<anonymous> (tests/unit/string.test.ts:8:21)",
      "",
      "  ● string utils › uppercases",
      "",
      '    Expected: "BAR"',
      '    Received: "bar"',
      "",
      "      at Object.<anonymous> (tests/unit/string.test.ts:12:21)",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "jest",
        filePath: "tests/unit/string.test.ts",
        testName: "string utils › trims whitespace",
        message: 'Expected: "foo"\nReceived: " foo "',
      },
      {
        runner: "jest",
        filePath: "tests/unit/string.test.ts",
        testName: "string utils › uppercases",
        message: 'Expected: "BAR"\nReceived: "bar"',
      },
    ]);
  });

  it("parses pytest short-summary failures", () => {
    const log = [
      "============================= test session starts ==============================",
      "collected 2 items",
      "",
      "tests/test_math.py FF                                                    [100%]",
      "",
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
      "FAILED tests/test_math.py::test_sub - assert 5 == 6",
      "============================== 2 failed in 0.01s ==============================",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "pytest",
        filePath: "tests/test_math.py",
        testName: "test_add",
        message: "assert 3 == 4",
      },
      {
        runner: "pytest",
        filePath: "tests/test_math.py",
        testName: "test_sub",
        message: "assert 5 == 6",
      },
    ]);
  });

  it("parses pytest failure sections when no summary is present", () => {
    const log = [
      "=================================== FAILURES ===================================",
      "__________________________________ test_add __________________________________",
      "",
      "    def test_add():",
      ">       assert add(1, 2) == 4",
      "E       assert 3 == 4",
      "",
      "tests/test_math.py:3: AssertionError",
      "============================== 1 failed in 0.01s ===============================",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "pytest",
        filePath: "tests/test_math.py",
        testName: "test_add",
        message: "assert 3 == 4",
      },
    ]);
  });

  it("parses go test failures", () => {
    const log = [
      "=== RUN   TestAdd",
      "--- FAIL: TestAdd (0.00s)",
      "    math_test.go:10: expected 1 + 2 to equal 4",
      "=== RUN   TestSub",
      "--- FAIL: TestSub (0.00s)",
      "    math_test.go:15: expected 5 - 2 to equal 2",
      "FAIL",
      "FAIL\texample.com/math\t0.012s",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "go",
        filePath: "math_test.go",
        testName: "TestAdd",
        message: "expected 1 + 2 to equal 4",
      },
      {
        runner: "go",
        filePath: "math_test.go",
        testName: "TestSub",
        message: "expected 5 - 2 to equal 2",
      },
    ]);
  });

  it("parses cargo test failures", () => {
    const log = [
      "running 1 test",
      "test tests::test_add ... FAILED",
      "",
      "failures:",
      "",
      "---- tests::test_add stdout ----",
      "thread 'tests::test_add' panicked at src/math.rs:10:5:",
      "assertion `left == right` failed",
      "  left: 3",
      " right: 4",
      "",
      "failures:",
      "    tests::test_add",
      "",
      "test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "cargo",
        filePath: "src/math.rs",
        testName: "tests::test_add",
        message: "assertion `left == right` failed\nleft: 3\nright: 4",
      },
    ]);
  });

  it("strips ANSI color codes before parsing", () => {
    const log =
      "\u001b[31mFAILED\u001b[0m tests/test_color.py::test_color - \u001b[33massert false\u001b[0m";

    expect(parseCiLog(log)).toEqual([
      {
        runner: "pytest",
        filePath: "tests/test_color.py",
        testName: "test_color",
        message: "assert false",
      },
    ]);
  });

  it("returns an empty array for empty or passing logs", () => {
    expect(parseCiLog("")).toEqual([]);
    expect(parseCiLog("  \n\n\t\n")).toEqual([]);

    const passingLog = [
      " ✓ tests/unit/math.test.ts (2 tests) 5ms",
      "",
      " Test Files  1 passed (1)",
      "      Tests  2 passed (2)",
      "",
      "PASS tests/unit/string.test.ts",
      "  ✓ string utils › trims whitespace",
      "",
      "Test Suites: 1 passed, 1 total",
      "Tests:       1 passed, 1 total",
    ].join("\n");

    expect(parseCiLog(passingLog)).toEqual([]);
  });

  it("deduplicates repeated failures in first-seen order", () => {
    const log = [
      "FAIL tests/a.test.ts > suite > repeats",
      "AssertionError: first",
      "",
      "FAIL tests/a.test.ts > suite > other",
      "AssertionError: other",
      "",
      "FAIL tests/a.test.ts > suite > repeats",
      "AssertionError: second",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "vitest",
        filePath: "tests/a.test.ts",
        testName: "suite > repeats",
        message: "AssertionError: first",
      },
      {
        runner: "vitest",
        filePath: "tests/a.test.ts",
        testName: "suite > other",
        message: "AssertionError: other",
      },
    ]);
  });

  it("preserves first-seen order across runners", () => {
    const log = [
      "--- FAIL: TestGo (0.00s)",
      "    go_test.go:1: go failure",
      "FAILED tests/test_py.py::test_py - py failure",
      "---- cargo_test stdout ----",
      "thread 'cargo_test' panicked at src/lib.rs:1:1: cargo failure",
    ].join("\n");

    expect(parseCiLog(log)).toEqual([
      {
        runner: "go",
        filePath: "go_test.go",
        testName: "TestGo",
        message: "go failure",
      },
      {
        runner: "pytest",
        filePath: "tests/test_py.py",
        testName: "test_py",
        message: "py failure",
      },
      {
        runner: "cargo",
        filePath: "src/lib.rs",
        testName: "cargo_test",
        message: "cargo failure",
      },
    ]);
  });

  it("normalizes relative paths cleanly", () => {
    const log = "FAIL ./tests//unit/../unit/math.test.ts > math > adds";

    expect(parseCiLog(log)).toEqual([
      {
        runner: "vitest",
        filePath: "tests/unit/math.test.ts",
        testName: "math > adds",
        message: "",
      },
    ]);
  });

  it("exposes ParsedFailure through the package entry point", () => {
    const failure: ParsedFailure = {
      runner: "cargo",
      filePath: null,
      testName: "example",
      message: "",
    };

    expect(failure).toEqual({
      runner: "cargo",
      filePath: null,
      testName: "example",
      message: "",
    });
  });
});
