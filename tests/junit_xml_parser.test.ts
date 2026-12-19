import { describe, expect, it } from "vitest";
import { parseJunitFailures } from "../src/junit_xml_parser.js";

const REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="ci">
  <testsuite name="com.example.MathTest" file="src/test/MathTest.java">
    <testcase classname="com.example.MathTest" name="adds" time="0.1"/>
    <testcase classname="com.example.MathTest" name="divides" time="0.2" line="42">
      <failure message="expected:&lt;2&gt; but was:&lt;3&gt;" type="org.junit.ComparisonFailure">org.junit.ComparisonFailure: expected:&lt;2&gt; but was:&lt;3&gt;
	at com.example.MathTest.divides(MathTest.java:42)</failure>
    </testcase>
    <testcase classname="com.example.MathTest" name="ignored">
      <skipped/>
    </testcase>
  </testsuite>
  <testsuite name="tests/test_io.py">
    <testcase classname="tests.test_io" name="test_read" time="1.5">
      <error type="FileNotFoundError"><![CDATA[Traceback (most recent call last):
  File "tests/test_io.py", line 7, in test_read
FileNotFoundError: data.csv]]></error>
    </testcase>
  </testsuite>
</testsuites>`;

describe("parseJunitFailures", () => {
  it("extracts failed testcases with classnames, stack traces and durations", () => {
    const report = parseJunitFailures(REPORT);
    expect(report.failures).toEqual([
      {
        suite: "com.example.MathTest",
        classname: "com.example.MathTest",
        name: "divides",
        kind: "failure",
        failureType: "org.junit.ComparisonFailure",
        message: "expected:<2> but was:<3>",
        stackTrace:
          "org.junit.ComparisonFailure: expected:<2> but was:<3>\n\tat com.example.MathTest.divides(MathTest.java:42)",
        durationSeconds: 0.2,
        file: "src/test/MathTest.java",
        line: 42,
      },
      {
        suite: "tests/test_io.py",
        classname: "tests.test_io",
        name: "test_read",
        kind: "error",
        failureType: "FileNotFoundError",
        message: "Traceback (most recent call last):",
        stackTrace:
          'Traceback (most recent call last):\n  File "tests/test_io.py", line 7, in test_read\nFileNotFoundError: data.csv',
        durationSeconds: 1.5,
        file: null,
        line: null,
      },
    ]);
  });

  it("reports run totals across all suites", () => {
    const { failures, ...totals } = parseJunitFailures(REPORT);
    expect(failures).toHaveLength(2);
    expect(totals).toEqual({
      totalTests: 4,
      passed: 1,
      failed: 1,
      errored: 1,
      skipped: 1,
      totalDurationSeconds: 1.8,
    });
  });

  it("sums durations without floating point noise and ignores missing or invalid times", () => {
    const report = parseJunitFailures(
      `<testsuite>
        <testcase name="a" time="0.1"/><testcase name="b" time="0.2"/>
        <testcase name="c"/><testcase name="d" time="n/a"/>
      </testsuite>`,
    );
    expect(report.totalDurationSeconds).toBe(0.3);
    expect(report.totalTests).toBe(4);
  });

  it("returns an empty report for passing, empty or non-JUnit input", () => {
    const empty = {
      totalTests: 0,
      passed: 0,
      failed: 0,
      errored: 0,
      skipped: 0,
      totalDurationSeconds: 0,
      failures: [],
    };
    expect(parseJunitFailures("")).toEqual(empty);
    expect(parseJunitFailures("plain log output")).toEqual(empty);
    expect(parseJunitFailures("<testsuites/>")).toEqual(empty);
    const passing = parseJunitFailures(`<testsuite name="s"><testcase name="ok" time="0.5"/></testsuite>`);
    expect(passing).toEqual({ ...empty, totalTests: 1, passed: 1, totalDurationSeconds: 0.5 });
  });

  it("keeps failures without a body, message or classname as nulls", () => {
    const [failure] = parseJunitFailures(`<testsuite><testcase name="bare"><failure/></testcase></testsuite>`).failures;
    expect(failure).toEqual({
      suite: "",
      classname: null,
      name: "bare",
      kind: "failure",
      failureType: null,
      message: null,
      stackTrace: null,
      durationSeconds: null,
      file: null,
      line: null,
    });
  });

  it("prefers <failure> over <error> when a testcase carries both", () => {
    const report = parseJunitFailures(
      `<testsuite><testcase name="t"><error message="e"/><failure message="f"/></testcase></testsuite>`,
    );
    expect(report.failures.map((f) => [f.kind, f.message])).toEqual([["failure", "f"]]);
    expect([report.failed, report.errored]).toEqual([1, 0]);
  });

  it("includes testcases from nested suites in document order", () => {
    const report = parseJunitFailures(
      `<testsuites>
        <testsuite name="outer"><testcase name="o1"><failure/></testcase>
          <testsuite name="inner"><testcase name="i1"><error/></testcase></testsuite>
        </testsuite>
        <testsuite name="last"><testcase name="l1"><failure/></testcase></testsuite>
      </testsuites>`,
    );
    expect(report.failures.map((f) => `${f.suite}/${f.name}`)).toEqual(["outer/o1", "inner/i1", "last/l1"]);
  });

  it("tolerates truncated reports and normalizes CRLF in stack traces", () => {
    const truncated = parseJunitFailures(`<testsuite name="t"><testcase name="a"><failure message="boom">at x\r\nat y`);
    expect(truncated.failures).toHaveLength(1);
    expect(truncated.failures[0]).toMatchObject({ message: "boom", stackTrace: "at x\nat y" });
  });

  it("is deterministic across repeated parses", () => {
    expect(parseJunitFailures(REPORT)).toEqual(parseJunitFailures(REPORT));
  });
});
