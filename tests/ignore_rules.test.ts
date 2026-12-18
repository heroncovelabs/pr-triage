import { describe, expect, it } from "vitest";
import { applyIgnoreRules, parseIgnoreConfig, type IgnoreRule } from "../src/ignore_rules.js";
import type { FailureFinding } from "../src/types.js";

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 1,
    testName: "a",
    summary: "boom",
    ...overrides,
  };
}

function rule(overrides: Partial<IgnoreRule> = {}): IgnoreRule {
  return { pattern: "*.test.ts", ecosystem: null, expires: null, reason: null, line: 1, ...overrides };
}

const NOW = new Date("2027-01-15T12:00:00Z");

describe("parseIgnoreConfig", () => {
  it("parses patterns, options, and inline reasons", () => {
    const text = [
      "tests/flaky/** expires=2027-02-01  # known flake, see #123",
      "src/*.ts ecosystem=tsc",
    ].join("\n");
    expect(parseIgnoreConfig(text)).toEqual([
      {
        pattern: "tests/flaky/**",
        ecosystem: null,
        expires: "2027-02-01",
        reason: "known flake, see #123",
        line: 1,
      },
      { pattern: "src/*.ts", ecosystem: "tsc", expires: null, reason: null, line: 2 },
    ]);
  });

  it("skips blank lines and full-line comments while keeping line numbers", () => {
    const text = "# header\n\n   \n  # indented comment\r\n*.py # python\r\n";
    expect(parseIgnoreConfig(text)).toEqual([
      { pattern: "*.py", ecosystem: null, expires: null, reason: "python", line: 5 },
    ]);
  });

  it("returns no rules for empty input", () => {
    expect(parseIgnoreConfig("")).toEqual([]);
    expect(parseIgnoreConfig("# only a comment")).toEqual([]);
  });

  it("treats a # without preceding whitespace as part of the pattern", () => {
    expect(parseIgnoreConfig("tests/c#.test.ts")[0].pattern).toBe("tests/c#.test.ts");
  });

  it("treats an empty inline comment as no reason", () => {
    expect(parseIgnoreConfig("*.ts #")[0].reason).toBeNull();
  });

  it("rejects malformed expiration dates", () => {
    expect(() => parseIgnoreConfig("*.ts expires=2027-1-01")).toThrow(/line 1: invalid expires date/);
    expect(() => parseIgnoreConfig("\n*.ts expires=2027-02-30")).toThrow(/line 2: invalid expires date/);
    expect(() => parseIgnoreConfig("*.ts expires=")).toThrow(/invalid expires date/);
  });

  it("rejects unknown ecosystems, unknown options, and duplicates", () => {
    expect(() => parseIgnoreConfig("*.ts ecosystem=mocha")).toThrow(/unknown ecosystem "mocha"/);
    expect(() => parseIgnoreConfig("*.ts owner=me")).toThrow(/unexpected option "owner=me"/);
    expect(() => parseIgnoreConfig("*.ts extra")).toThrow(/unexpected option "extra"/);
    expect(() => parseIgnoreConfig("*.ts ecosystem=tsc ecosystem=jest")).toThrow(/unexpected option/);
    expect(() => parseIgnoreConfig("*.ts expires=2027-01-01 expires=2027-01-02")).toThrow(
      /unexpected option/,
    );
  });
});

describe("applyIgnoreRules", () => {
  const failures: FailureFinding[] = [
    finding({ file: "tests/flaky/net.test.ts" }),
    finding({ ecosystem: "tsc", file: "src/c.ts", testName: null }),
    finding({ ecosystem: "pytest", file: "py/test_b.py", testName: "test_b" }),
    finding({ ecosystem: "unknown", file: null, line: null, testName: null, summary: "crash" }),
  ];

  it("splits failures into kept and ignored, preserving input order", () => {
    const rules = parseIgnoreConfig("tests/flaky/**  # flaky\n*.py");
    const result = applyIgnoreRules(failures, rules, { now: NOW });
    expect(result.kept).toEqual([failures[1], failures[3]]);
    expect(result.ignored).toEqual([
      { failure: failures[0], rule: rules[0] },
      { failure: failures[2], rule: rules[1] },
    ]);
  });

  it("attributes each failure to the first matching rule", () => {
    const rules = [rule({ pattern: "**", line: 1 }), rule({ pattern: "*.ts", line: 2 })];
    const result = applyIgnoreRules([failures[1]], rules, { now: NOW });
    expect(result.ignored[0].rule.line).toBe(1);
  });

  it("restricts matches to the rule's ecosystem", () => {
    const rules = parseIgnoreConfig("*.ts ecosystem=tsc");
    const result = applyIgnoreRules(failures, rules, { now: NOW });
    expect(result.ignored.map((entry) => entry.failure)).toEqual([failures[1]]);
  });

  it("never matches failures without a file", () => {
    const result = applyIgnoreRules([failures[3]], [rule({ pattern: "**" })], { now: NOW });
    expect(result).toEqual({ kept: [failures[3]], ignored: [] });
  });

  it("applies rules before their expiration date and skips them from that date on", () => {
    const rules = [rule({ pattern: "net.test.ts", expires: "2027-01-16" })];
    const target = [failures[0]];
    expect(applyIgnoreRules(target, rules, { now: NOW }).ignored).toHaveLength(1);
    expect(
      applyIgnoreRules(target, rules, { now: new Date("2027-01-15T23:59:59Z") }).ignored,
    ).toHaveLength(1);
    expect(
      applyIgnoreRules(target, rules, { now: new Date("2027-01-16T00:00:00Z") }).kept,
    ).toEqual(target);
  });

  it("falls through an expired rule to a later active one", () => {
    const rules = parseIgnoreConfig("tests/** expires=2026-12-01\n*.test.ts # still flaky");
    const result = applyIgnoreRules([failures[0]], rules, { now: NOW });
    expect(result.ignored).toEqual([{ failure: failures[0], rule: rules[1] }]);
  });

  it("keeps everything when there are no rules or no failures", () => {
    expect(applyIgnoreRules(failures, [], { now: NOW })).toEqual({ kept: failures, ignored: [] });
    expect(applyIgnoreRules([], [rule()], { now: NOW })).toEqual({ kept: [], ignored: [] });
  });

  it("does not mutate its inputs", () => {
    const input = [...failures];
    const rules = parseIgnoreConfig("**");
    applyIgnoreRules(input, rules, { now: NOW });
    expect(input).toEqual(failures);
    expect(rules).toEqual(parseIgnoreConfig("**"));
  });
});
