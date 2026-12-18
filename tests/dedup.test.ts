import { describe, expect, it } from "vitest";
import { deduplicateFailures, fingerprintFailure } from "../src/dedup.js";
import type { MatrixFailure } from "../src/dedup.js";

function failure(
  jobName: string,
  overrides: Partial<Omit<MatrixFailure, "jobName">> = {},
): MatrixFailure {
  return {
    jobName,
    file: "tests/test_math.py",
    line: 12,
    testName: "test_add",
    message: "AssertionError: assert 3 == 4",
    ...overrides,
  };
}

describe("fingerprintFailure", () => {
  it("returns a stable lowercase hex digest", () => {
    const fingerprint = fingerprintFailure(failure("py3.10"));

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintFailure(failure("py3.10"))).toBe(fingerprint);
  });

  it("ignores the job name", () => {
    expect(fingerprintFailure(failure("test (3.10)"))).toBe(
      fingerprintFailure(failure("test (3.12)")),
    );
  });

  it("distinguishes failures by file, line, test name and message", () => {
    const base = fingerprintFailure(failure("job"));

    expect(fingerprintFailure(failure("job", { file: "tests/test_other.py" }))).not.toBe(base);
    expect(fingerprintFailure(failure("job", { line: 13 }))).not.toBe(base);
    expect(fingerprintFailure(failure("job", { testName: "test_sub" }))).not.toBe(base);
    expect(fingerprintFailure(failure("job", { message: "AssertionError: assert 3 == 5" }))).not.toBe(base);
  });

  it("treats missing, null and blank optional fields alike", () => {
    const bare: MatrixFailure = { jobName: "job", message: "boom" };
    const nulls: MatrixFailure = { jobName: "job", file: null, line: null, testName: null, message: "boom" };
    const blanks: MatrixFailure = { jobName: "job", file: "", testName: "  ", message: "boom" };

    expect(fingerprintFailure(nulls)).toBe(fingerprintFailure(bare));
    expect(fingerprintFailure(blanks)).toBe(fingerprintFailure(bare));
  });

  it("does not confuse line 0 with a missing line", () => {
    expect(fingerprintFailure(failure("job", { line: 0 }))).not.toBe(
      fingerprintFailure(failure("job", { line: null })),
    );
  });

  it("normalizes Windows separators and leading ./ in file paths", () => {
    expect(fingerprintFailure(failure("windows", { file: ".\\tests\\test_math.py" }))).toBe(
      fingerprintFailure(failure("ubuntu", { file: "tests/test_math.py" })),
    );
  });

  it("strips runner workspace roots across operating systems", () => {
    const linux = failure("ubuntu", {
      file: "/home/runner/work/repo/repo/tests/test_math.py",
      message: "Error in /home/runner/work/repo/repo/src/math.py:4",
    });
    const macos = failure("macos", {
      file: "/Users/runner/work/repo/repo/tests/test_math.py",
      message: "Error in /Users/runner/work/repo/repo/src/math.py:4",
    });
    const windows = failure("windows", {
      file: "D:\\a\\repo\\repo\\tests\\test_math.py",
      message: "Error in D:\\a\\repo\\repo\\src\\math.py:4",
    });

    expect(fingerprintFailure(macos)).toBe(fingerprintFailure(linux));
    expect(fingerprintFailure(windows)).toBe(fingerprintFailure(linux));
    expect(fingerprintFailure(linux)).toBe(
      fingerprintFailure(failure("local", { message: "Error in src/math.py:4" })),
    );
  });

  it("ignores interpreter versions and site-packages prefixes", () => {
    const py310 = failure("py3.10", {
      message:
        'File "/opt/hostedtoolcache/Python/3.10.14/x64/lib/python3.10/site-packages/requests/api.py", line 59\nConnectionError',
    });
    const py312 = failure("py3.12", {
      message:
        'File "/opt/hostedtoolcache/Python/3.12.4/x64/lib/python3.12/site-packages/requests/api.py", line 59\nConnectionError',
    });

    expect(fingerprintFailure(py312)).toBe(fingerprintFailure(py310));
  });

  it("ignores ANSI codes, line endings, whitespace, addresses and durations", () => {
    const first = failure("a", {
      message: "\u001b[31mFAILED\u001b[0m  <Foo object at 0x7f3a2b1c>\r\nfinished in 0.42s\r\n",
    });
    const second = failure("b", {
      message: "FAILED <Foo object at 0x10e9d4f90>\n\nfinished in 1.07s",
    });

    expect(fingerprintFailure(second)).toBe(fingerprintFailure(first));
  });

  it("keeps meaningful version numbers in assertion messages", () => {
    expect(fingerprintFailure(failure("a", { message: "expected 3.10 got 3.11" }))).not.toBe(
      fingerprintFailure(failure("a", { message: "expected 3.10 got 3.12" })),
    );
  });
});

describe("deduplicateFailures", () => {
  it("returns an empty array for no failures", () => {
    expect(deduplicateFailures([])).toEqual([]);
  });

  it("collapses identical failures across a Python version matrix", () => {
    const result = deduplicateFailures([
      failure("test (3.12)"),
      failure("test (3.10)"),
      failure("test (3.11)"),
    ]);

    expect(result).toEqual([
      {
        fingerprint: fingerprintFailure(failure("test (3.12)")),
        file: "tests/test_math.py",
        line: 12,
        testName: "test_add",
        message: "AssertionError: assert 3 == 4",
        jobNames: ["test (3.10)", "test (3.11)", "test (3.12)"],
        occurrences: 3,
      },
    ]);
  });

  it("collapses failures across OS variants and keeps the first occurrence verbatim", () => {
    const result = deduplicateFailures([
      failure("windows-latest", { file: "tests\\test_math.py" }),
      failure("ubuntu-latest"),
      failure("macos-latest"),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].file).toBe("tests\\test_math.py");
    expect(result[0].jobNames).toEqual(["macos-latest", "ubuntu-latest", "windows-latest"]);
    expect(result[0].occurrences).toBe(3);
  });

  it("keeps distinct failures separate in first-occurrence order", () => {
    const result = deduplicateFailures([
      failure("py3.11", { testName: "test_sub", line: 20 }),
      failure("py3.10"),
      failure("py3.10", { testName: "test_sub", line: 20 }),
      failure("py3.12", { message: "TypeError: unsupported operand" }),
    ]);

    expect(result.map((entry) => [entry.testName, entry.jobNames, entry.occurrences])).toEqual([
      ["test_sub", ["py3.10", "py3.11"], 2],
      ["test_add", ["py3.10"], 1],
      ["test_add", ["py3.12"], 1],
    ]);
  });

  it("counts repeated occurrences within one job without duplicating its name", () => {
    const result = deduplicateFailures([failure("py3.11"), failure("py3.11"), failure("py3.12")]);

    expect(result).toHaveLength(1);
    expect(result[0].jobNames).toEqual(["py3.11", "py3.12"]);
    expect(result[0].occurrences).toBe(3);
  });

  it("fills missing optional fields with null", () => {
    const result = deduplicateFailures([{ jobName: "lint", message: "boom" }]);

    expect(result).toEqual([
      {
        fingerprint: fingerprintFailure({ jobName: "lint", message: "boom" }),
        file: null,
        line: null,
        testName: null,
        message: "boom",
        jobNames: ["lint"],
        occurrences: 1,
      },
    ]);
  });

  it("is deterministic and does not mutate its input", () => {
    const input = [failure("b"), failure("a"), failure("c", { line: 99 })];
    const snapshot = structuredClone(input);

    const first = deduplicateFailures(input);
    const second = deduplicateFailures(input);

    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
  });

  it("produces job names independent of input order", () => {
    const forward = deduplicateFailures([failure("c"), failure("a"), failure("b")]);
    const reverse = deduplicateFailures([failure("b"), failure("a"), failure("c")]);

    expect(forward[0].jobNames).toEqual(["a", "b", "c"]);
    expect(reverse[0].jobNames).toEqual(forward[0].jobNames);
  });
});
