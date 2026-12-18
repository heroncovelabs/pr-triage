import { describe, expect, it } from "vitest";
import { formatTerminalTriage } from "../src/terminal_pretty.js";
import type { FailureFinding, TriageReport } from "../src/types.js";

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 1,
    testName: null,
    summary: "Something failed",
    ...overrides,
  };
}

function report(findings: FailureFinding[], overrides: Partial<TriageReport> = {}): TriageReport {
  return {
    schemaVersion: "0.1",
    ecosystem: "vitest",
    findings,
    suggestedVerifyCommand: null,
    ...overrides,
  };
}

const MIXED = report(
  [
    finding({ file: "tests/b.test.ts", line: 10, testName: "b works", summary: "boom" }),
    finding({ file: null, line: null, summary: "Unhandled rejection\nat process" }),
    finding({ file: "tests/a.test.ts", line: 20, testName: "a second", summary: "expected 2 to be 3" }),
    finding({ file: "tests/a.test.ts", line: 5, testName: "a first", summary: "expected 1 to be 2" }),
  ],
  { suggestedVerifyCommand: "npx vitest run tests/a.test.ts tests/b.test.ts" },
);

const ESC = "\u001b";

describe("formatTerminalTriage", () => {
  it("renders grouped failures with pointers and the suggested verify command", () => {
    expect(formatTerminalTriage(MIXED)).toBe(
      [
        "✖ 4 failures in 2 files [vitest]",
        "",
        "tests/a.test.ts (2 failures)",
        "  ✖ tests/a.test.ts:5 a first",
        "    expected 1 to be 2",
        "  ✖ tests/a.test.ts:20 a second",
        "    expected 2 to be 3",
        "",
        "tests/b.test.ts (1 failure)",
        "  ✖ tests/b.test.ts:10 b works",
        "    boom",
        "",
        "(no file) (1 failure)",
        "  ✖ Unhandled rejection",
        "    at process",
        "",
        "Next steps:",
        "  $ npx vitest run tests/a.test.ts tests/b.test.ts",
        "",
      ].join("\n"),
    );
  });

  it("is deterministic regardless of input order", () => {
    const reversed = { ...MIXED, findings: [...MIXED.findings].reverse() };
    expect(formatTerminalTriage(reversed)).toBe(formatTerminalTriage(MIXED));
    expect(formatTerminalTriage(MIXED)).toBe(formatTerminalTriage(MIXED));
  });

  it("does not mutate the input report", () => {
    const before = JSON.stringify(MIXED);
    formatTerminalTriage(MIXED, { maxItems: 1, color: true });
    expect(JSON.stringify(MIXED)).toBe(before);
  });

  it("renders an all-clear line for an empty report", () => {
    expect(formatTerminalTriage(report([]))).toBe("✔ No failures found [vitest]\n");
  });

  it("still lists the suggested verify command for an empty report", () => {
    const output = formatTerminalTriage(report([], { suggestedVerifyCommand: "npx vitest run" }));
    expect(output).toBe("✔ No failures found [vitest]\n\nNext steps:\n  $ npx vitest run\n");
  });

  it("uses singular wording for a single failure", () => {
    const output = formatTerminalTriage(report([finding()]));
    expect(output.split("\n")[0]).toBe("✖ 1 failure in 1 file [vitest]");
    expect(output).toContain("tests/a.test.ts (1 failure)");
  });

  it("omits the line number when it is unknown", () => {
    const output = formatTerminalTriage(report([finding({ line: null, testName: "t" })]));
    expect(output).toContain("  ✖ tests/a.test.ts t\n");
  });

  it("counts only failures with a file towards the file total", () => {
    const output = formatTerminalTriage(report([finding({ file: null, line: null })]));
    expect(output.split("\n")[0]).toBe("✖ 1 failure in 0 files [vitest]");
    expect(output).toContain("(no file) (1 failure)\n  ✖ Something failed\n");
  });

  it("renders a finding with an empty summary and no pointer", () => {
    const output = formatTerminalTriage(report([finding({ file: null, line: null, summary: "" })]));
    expect(output).toContain("(no file) (1 failure)\n  ✖ \n");
  });

  it("drops blank lines inside multi-line summaries", () => {
    const output = formatTerminalTriage(report([finding({ summary: "first\r\n\r\n  \nsecond" })]));
    expect(output).toContain("  ✖ tests/a.test.ts:1\n    first\n    second\n");
  });

  describe("maxItems", () => {
    it("caps shown failures and reports how many were hidden", () => {
      const output = formatTerminalTriage(MIXED, { maxItems: 2 });
      expect(output).toContain("tests/a.test.ts (2 failures)");
      expect(output).not.toContain("tests/b.test.ts (");
      expect(output).not.toContain("(no file)");
      expect(output).toContain("… 2 more failures not shown (showing 2 of 4)");
      expect(output.split("\n")[0]).toBe("✖ 4 failures in 2 files [vitest]");
    });

    it("keeps the full group total when a group is cut part-way", () => {
      const output = formatTerminalTriage(MIXED, { maxItems: 1 });
      expect(output).toContain("tests/a.test.ts (2 failures)");
      expect(output).toContain("a first");
      expect(output).not.toContain("a second");
      expect(output).toContain("… 3 more failures not shown (showing 1 of 4)");
    });

    it("still shows verify commands when items are hidden", () => {
      const output = formatTerminalTriage(MIXED, { maxItems: 0 });
      expect(output).not.toContain("  ✖");
      expect(output).toContain("… 4 more failures not shown (showing 0 of 4)");
      expect(output.trimEnd().endsWith("$ npx vitest run tests/a.test.ts tests/b.test.ts")).toBe(true);
    });

    it("omits the overflow note when everything fits", () => {
      expect(formatTerminalTriage(MIXED, { maxItems: 4 })).not.toContain("not shown");
      expect(formatTerminalTriage(MIXED, { maxItems: 4 })).toBe(formatTerminalTriage(MIXED));
    });

    it("rejects invalid limits", () => {
      expect(() => formatTerminalTriage(MIXED, { maxItems: -1 })).toThrow(RangeError);
      expect(() => formatTerminalTriage(MIXED, { maxItems: 1.5 })).toThrow(RangeError);
      expect(() => formatTerminalTriage(MIXED, { maxItems: Number.NaN })).toThrow(RangeError);
    });
  });

  describe("verify commands", () => {
    it("derives a re-run command per ecosystem when none is suggested", () => {
      const output = formatTerminalTriage(
        report([
          finding({ ecosystem: "pytest", file: "tests/test_x.py", line: 3 }),
          finding({ ecosystem: "vitest", file: "tests/b.test.ts" }),
          finding({ ecosystem: "vitest", file: "tests/a.test.ts" }),
          finding({ ecosystem: "vitest", file: "tests/a.test.ts", line: 9 }),
          finding({ ecosystem: "tsc", file: "src/x.ts", line: 4 }),
          finding({ ecosystem: "eslint", file: "src/y.ts", line: 2 }),
          finding({ ecosystem: "jest", file: "src/z.test.js", line: 2 }),
          finding({ ecosystem: "unknown", file: "README.md" }),
        ]),
      );
      expect(output.slice(output.indexOf("Next steps:"))).toBe(
        [
          "Next steps:",
          "  $ npx vitest run tests/a.test.ts tests/b.test.ts",
          "  $ npx jest src/z.test.js",
          "  $ python -m pytest tests/test_x.py",
          "  $ npx tsc --noEmit",
          "  $ npx eslint src/y.ts",
          "",
        ].join("\n"),
      );
    });

    it("falls back to whole-suite commands when no files are known", () => {
      const output = formatTerminalTriage(
        report([
          finding({ ecosystem: "vitest", file: null, line: null }),
          finding({ ecosystem: "eslint", file: null, line: null }),
        ]),
      );
      expect(output).toContain("  $ npx vitest run\n  $ npx eslint .\n");
    });

    it("omits the next-steps section when nothing can be suggested", () => {
      const output = formatTerminalTriage(report([finding({ ecosystem: "unknown" })], { ecosystem: "unknown" }));
      expect(output).not.toContain("Next steps:");
      expect(output.split("\n")[0]).toBe("✖ 1 failure in 1 file [unknown]");
    });

    it("ignores a blank suggested command", () => {
      const output = formatTerminalTriage(report([finding()], { suggestedVerifyCommand: "   " }));
      expect(output).toContain("  $ npx vitest run tests/a.test.ts\n");
    });

    it("shell-quotes unusual file paths", () => {
      const output = formatTerminalTriage(report([finding({ file: "tests/it's here.test.ts" })]));
      expect(output).toContain("  $ npx vitest run 'tests/it'\\''s here.test.ts'\n");
    });
  });

  describe("color", () => {
    it("emits no escape codes by default or when disabled", () => {
      expect(formatTerminalTriage(MIXED)).not.toContain(ESC);
      expect(formatTerminalTriage(MIXED, { color: false })).not.toContain(ESC);
    });

    it("styles headline, pointers and test names when enabled", () => {
      const output = formatTerminalTriage(MIXED, { color: true });
      expect(output).toContain(`${ESC}[1m${ESC}[31m✖ 4 failures in 2 files${ESC}[0m${ESC}[0m`);
      expect(output).toContain(`${ESC}[36mtests/a.test.ts:5${ESC}[0m`);
      expect(output).toContain(`${ESC}[1ma first${ESC}[0m`);
    });

    it("renders the same text once escape codes are stripped", () => {
      const stripped = formatTerminalTriage(MIXED, { color: true }).replace(/\u001b\[[0-9;]*m/g, "");
      expect(stripped).toBe(formatTerminalTriage(MIXED));
    });

    it("colours the all-clear line green", () => {
      expect(formatTerminalTriage(report([]), { color: true })).toBe(
        `${ESC}[32m✔ No failures found${ESC}[0m ${ESC}[2m[vitest]${ESC}[0m\n`,
      );
    });
  });

  it("strips escape sequences and control characters from untrusted text", () => {
    const output = formatTerminalTriage(
      report([
        finding({
          file: `tests/${ESC}[31mevil.test.ts`,
          testName: `name${ESC}[2J\u0007`,
          summary: `${ESC}[1mbold${ESC}[0m\ttext`,
        }),
      ]),
    );
    expect(output).not.toContain(ESC);
    expect(output).not.toContain("\u0007");
    expect(output).toContain("  ✖ tests/evil.test.ts:1 name\n    bold\ttext\n");
  });
});
