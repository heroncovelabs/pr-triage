import { describe, expect, it } from "vitest";
import { buildTriageReport, normalizeLogText } from "../src/index.js";

describe("pr-triage kernel", () => {
  it("strips ANSI codes and normalizes CRLF deterministically", () => {
    const raw = "\u001b[31mFAIL\u001b[0m tests/foo.test.ts\r\nExpected 1 to be 2\r";
    expect(normalizeLogText(raw)).toBe("FAIL tests/foo.test.ts\nExpected 1 to be 2\n");
  });

  it("sorts findings deterministically by file, line, and summary", () => {
    const report = buildTriageReport([
      { ecosystem: "vitest", file: "tests/b.test.ts", line: 10, testName: "b", summary: "boom" },
      { ecosystem: "vitest", file: "tests/a.test.ts", line: 5, testName: "a", summary: "fail" },
    ], "npx vitest run tests/a.test.ts tests/b.test.ts");
    expect(report.schemaVersion).toBe("0.1");
    expect(report.ecosystem).toBe("vitest");
    expect(report.findings.map((f) => f.file)).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
  });
});
