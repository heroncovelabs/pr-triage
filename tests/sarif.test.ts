import { describe, expect, it } from "vitest";
import { buildSarifLog, normalizeArtifactUri, serializeSarifLog } from "../src/sarif.js";
import type { SarifFailureRecord } from "../src/sarif.js";
import type { ParsedFailure } from "../src/parsers.js";

function failure(overrides: Partial<SarifFailureRecord> = {}): SarifFailureRecord {
  return { category: "code_regression", message: "expected 1 to be 2", ...overrides };
}

function results(failures: SarifFailureRecord[]) {
  return buildSarifLog(failures).runs[0].results;
}

describe("buildSarifLog", () => {
  it("produces a SARIF 2.1.0 envelope with the pr-triage driver", () => {
    const log = buildSarifLog([]);
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toBe("https://json.schemastore.org/sarif-2.1.0.json");
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0].tool.driver.name).toBe("pr-triage");
    expect(log.runs[0].tool.driver).not.toHaveProperty("version");
    expect(log.runs[0].results).toEqual([]);
  });

  it("includes the tool version only when provided", () => {
    const log = buildSarifLog([], { toolVersion: "0.1.0" });
    expect(Object.keys(log.runs[0].tool.driver)).toEqual(["name", "version", "rules"]);
    expect(log.runs[0].tool.driver.version).toBe("0.1.0");
  });

  it("declares one rule per failure class in a fixed order", () => {
    const rules = buildSarifLog([]).runs[0].tool.driver.rules;
    expect(rules.map((r) => r.id)).toEqual([
      "code_regression",
      "type_or_lint",
      "dependency_or_lockfile",
      "env_flake",
      "timeout",
      "unclassified",
    ]);
    for (const rule of rules) {
      expect(rule.shortDescription.text).not.toBe("");
      expect(["error", "warning"]).toContain(rule.defaultConfiguration.level);
    }
  });

  it("maps each failure class to its ruleId, ruleIndex and level", () => {
    const log = buildSarifLog([
      failure({ category: "timeout", message: "t" }),
      failure({ category: "type_or_lint", message: "l" }),
      failure({ category: "env_flake", message: "e" }),
    ]);
    const { rules } = log.runs[0].tool.driver;
    for (const result of log.runs[0].results) {
      expect(rules[result.ruleIndex].id).toBe(result.ruleId);
      expect(result.level).toBe(rules[result.ruleIndex].defaultConfiguration.level);
    }
    expect(log.runs[0].results.map((r) => [r.ruleId, r.level])).toEqual([
      ["type_or_lint", "error"],
      ["env_flake", "warning"],
      ["timeout", "warning"],
    ]);
  });

  it("falls back to the unclassified rule for missing or unknown classes", () => {
    const ruleIds = results([
      failure({ category: undefined, message: "a" }),
      failure({ category: null, message: "b" }),
      failure({ category: "made_up", message: "c" }),
    ]).map((r) => r.ruleId);
    expect(ruleIds).toEqual(["unclassified", "unclassified", "unclassified"]);
  });

  it("emits a physical location with uri and startLine", () => {
    const [result] = results([failure({ file: "src/a.ts", line: 12 })]);
    expect(result).toEqual({
      ruleId: "code_regression",
      ruleIndex: 0,
      level: "error",
      message: { text: "expected 1 to be 2" },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "src/a.ts" },
            region: { startLine: 12 },
          },
        },
      ],
    });
  });

  it("omits the region when the line is missing or invalid", () => {
    for (const line of [undefined, null, 0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const [result] = results([failure({ file: "src/a.ts", line })]);
      expect(result.locations).toEqual([{ physicalLocation: { artifactLocation: { uri: "src/a.ts" } } }]);
    }
  });

  it("omits locations entirely when there is no file", () => {
    const [result] = results([failure({ file: null, line: 4 })]);
    expect(result).not.toHaveProperty("locations");
  });

  it("omits locations for unsafe paths instead of emitting them", () => {
    const unsafe = ["../secret.ts", "src/../../etc/passwd", "/etc/passwd", "C:\\repo\\a.ts", "file:///etc/passwd"];
    for (const file of unsafe) {
      const [result] = results([failure({ file, line: 1 })]);
      expect(result).not.toHaveProperty("locations");
    }
  });

  it("accepts ParsedFailure records via filePath", () => {
    const parsed: ParsedFailure = {
      runner: "pytest",
      filePath: "tests/test_app.py",
      testName: "test_login",
      message: "AssertionError: assert 1 == 2",
    };
    const [result] = results([{ ...parsed, category: "code_regression" }]);
    expect(result.locations?.[0].physicalLocation.artifactLocation.uri).toBe("tests/test_app.py");
    expect(result.message.text).toBe("test_login: AssertionError: assert 1 == 2");
  });

  it("prefers file over filePath when both are present", () => {
    const [result] = results([failure({ file: "src/a.ts", filePath: "src/b.ts" })]);
    expect(result.locations?.[0].physicalLocation.artifactLocation.uri).toBe("src/a.ts");
  });

  it("uses a default message when the message is blank", () => {
    expect(results([failure({ message: "   " })])[0].message.text).toBe("CI failure");
    expect(results([failure({ message: "", testName: "suite > case" })])[0].message.text).toBe(
      "suite > case: CI failure",
    );
  });

  it("sorts results by rule, uri, line and message regardless of input order", () => {
    const input = [
      failure({ category: "timeout", message: "slow", file: "src/z.ts" }),
      failure({ message: "b", file: "src/b.ts", line: 20 }),
      failure({ message: "a", file: "src/b.ts", line: 3 }),
      failure({ message: "no location" }),
      failure({ message: "z", file: "src/a.ts", line: 9 }),
      failure({ message: "y", file: "src/a.ts", line: 9 }),
    ];
    const summary = (r: ReturnType<typeof results>[number]) =>
      `${r.ruleId}|${r.locations?.[0].physicalLocation.artifactLocation.uri ?? "-"}|${r.message.text}`;
    const expected = [
      "code_regression|-|no location",
      "code_regression|src/a.ts|y",
      "code_regression|src/a.ts|z",
      "code_regression|src/b.ts|a",
      "code_regression|src/b.ts|b",
      "timeout|src/z.ts|slow",
    ];
    expect(results(input).map(summary)).toEqual(expected);
    expect(results([...input].reverse()).map(summary)).toEqual(expected);
  });

  it("does not mutate the input or share rule objects between logs", () => {
    const input = [failure({ file: "./src/a.ts", line: 2 })];
    const snapshot = structuredClone(input);
    const first = buildSarifLog(input);
    first.runs[0].tool.driver.rules[0].shortDescription.text = "changed";
    expect(input).toEqual(snapshot);
    expect(buildSarifLog(input).runs[0].tool.driver.rules[0].shortDescription.text).not.toBe("changed");
  });
});

describe("normalizeArtifactUri", () => {
  it("keeps clean relative paths unchanged", () => {
    expect(normalizeArtifactUri("src/sarif.ts")).toBe("src/sarif.ts");
  });

  it("normalizes separators, dot segments and duplicate slashes", () => {
    expect(normalizeArtifactUri("./src//nested/./a.ts")).toBe("src/nested/a.ts");
    expect(normalizeArtifactUri("src\\win\\b.ts")).toBe("src/win/b.ts");
    expect(normalizeArtifactUri("  tests/a.test.ts  ")).toBe("tests/a.test.ts");
  });

  it("percent-encodes characters that are not URI-safe", () => {
    expect(normalizeArtifactUri("src/my file#1.ts")).toBe("src/my%20file%231.ts");
    expect(normalizeArtifactUri("src/%2e%2e/a.ts")).toBe("src/%252e%252e/a.ts");
  });

  it("rejects traversal, absolute paths, schemes and control characters", () => {
    for (const path of [
      "..",
      "../a.ts",
      "src/../a.ts",
      "src\\..\\..\\a.ts",
      "/abs/a.ts",
      "\\\\server\\share\\a.ts",
      "C:/repo/a.ts",
      "c:a.ts",
      "https://example.com/a.ts",
      "javascript:alert(1)",
      "src/a\u0000.ts",
      "src/a\n.ts",
    ]) {
      expect(normalizeArtifactUri(path)).toBeNull();
    }
  });

  it("returns null for empty or non-string input", () => {
    expect(normalizeArtifactUri("")).toBeNull();
    expect(normalizeArtifactUri("   ")).toBeNull();
    expect(normalizeArtifactUri("./")).toBeNull();
    expect(normalizeArtifactUri(null)).toBeNull();
    expect(normalizeArtifactUri(undefined)).toBeNull();
  });
});

describe("serializeSarifLog", () => {
  it("serializes to pretty-printed JSON with a trailing newline", () => {
    const log = buildSarifLog([failure({ file: "src/a.ts", line: 1 })], { toolVersion: "0.1.0" });
    const text = serializeSarifLog(log);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.startsWith('{\n  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",\n  "version": "2.1.0",')).toBe(
      true,
    );
    expect(JSON.parse(text)).toEqual(log);
  });

  it("is byte-identical for equivalent inputs in different orders", () => {
    const input = [
      failure({ category: "env_flake", message: "ECONNRESET", file: "src/net.ts", line: 7 }),
      failure({ category: "type_or_lint", message: "error TS2322", file: "src/types.ts", line: 3 }),
      failure({ category: "dependency_or_lockfile", message: "ERESOLVE" }),
    ];
    expect(serializeSarifLog(buildSarifLog(input))).toBe(serializeSarifLog(buildSarifLog([...input].reverse())));
  });
});
