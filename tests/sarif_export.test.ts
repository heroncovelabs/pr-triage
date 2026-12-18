import { describe, expect, it } from "vitest";
import { buildTriageReport } from "../src/index.js";
import { exportTriageSarif, exportTriageSarifJson } from "../src/sarif_export.js";
import type { FailureFinding } from "../src/types.js";

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return { ecosystem: "vitest", file: null, line: null, testName: null, summary: "expected 1 to be 2", ...overrides };
}

function results(findings: FailureFinding[]) {
  return exportTriageSarif(findings).runs[0].results;
}

const FINGERPRINT_KEY = "prTriageFinding/v1";

describe("exportTriageSarif", () => {
  it("produces a SARIF 2.1.0 envelope with the pr-triage driver", () => {
    const log = exportTriageSarif([]);
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toBe("https://json.schemastore.org/sarif-2.1.0.json");
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0].tool.driver.name).toBe("pr-triage");
    expect(log.runs[0].tool.driver).not.toHaveProperty("version");
    expect(log.runs[0].results).toEqual([]);
  });

  it("includes the tool version only when provided", () => {
    const log = exportTriageSarif([], { toolVersion: "0.1.0" });
    expect(Object.keys(log.runs[0].tool.driver)).toEqual(["name", "version", "rules"]);
    expect(log.runs[0].tool.driver.version).toBe("0.1.0");
  });

  it("declares one rule per ecosystem in a fixed order", () => {
    const rules = exportTriageSarif([]).runs[0].tool.driver.rules;
    expect(rules.map((r) => r.id)).toEqual([
      "pr-triage/pytest",
      "pr-triage/vitest",
      "pr-triage/jest",
      "pr-triage/tsc",
      "pr-triage/eslint",
      "pr-triage/unknown",
    ]);
    for (const rule of rules) {
      expect(rule.name).not.toBe("");
      expect(rule.shortDescription.text).not.toBe("");
    }
    expect(rules.map((r) => r.defaultConfiguration.level)).toEqual([
      "error",
      "error",
      "error",
      "error",
      "error",
      "warning",
    ]);
  });

  it("accepts a full triage report as input", () => {
    const report = buildTriageReport(
      [finding({ ecosystem: "pytest", file: "tests/test_app.py", line: 4, testName: "test_login" })],
      "pytest tests/test_app.py",
    );
    expect(exportTriageSarif(report)).toEqual(exportTriageSarif(report.findings));
    expect(exportTriageSarif(report).runs[0].results[0].ruleId).toBe("pr-triage/pytest");
  });

  it("emits a full result with location, region and fingerprint", () => {
    const [result] = results([finding({ file: "src/a.ts", line: 12, testName: "math > adds" })]);
    expect(result).toEqual({
      ruleId: "pr-triage/vitest",
      ruleIndex: 1,
      level: "error",
      message: { text: "math > adds: expected 1 to be 2" },
      partialFingerprints: { [FINGERPRINT_KEY]: expect.stringMatching(/^[0-9a-f]{64}$/) },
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

  it("maps each ecosystem to its ruleId, ruleIndex and level", () => {
    const log = exportTriageSarif([
      finding({ ecosystem: "unknown", summary: "u" }),
      finding({ ecosystem: "eslint", summary: "e" }),
      finding({ ecosystem: "tsc", summary: "t" }),
      finding({ ecosystem: "jest", summary: "j" }),
    ]);
    const { rules } = log.runs[0].tool.driver;
    for (const result of log.runs[0].results) {
      expect(rules[result.ruleIndex].id).toBe(result.ruleId);
      expect(result.level).toBe(rules[result.ruleIndex].defaultConfiguration.level);
    }
    expect(log.runs[0].results.map((r) => [r.ruleId, r.level])).toEqual([
      ["pr-triage/jest", "error"],
      ["pr-triage/tsc", "error"],
      ["pr-triage/eslint", "error"],
      ["pr-triage/unknown", "warning"],
    ]);
  });

  it("falls back to the unknown rule for unrecognized ecosystems", () => {
    const bogus = finding({ ecosystem: "mocha" as FailureFinding["ecosystem"] });
    expect(results([bogus])[0].ruleId).toBe("pr-triage/unknown");
  });

  it("omits the region when the line is missing or invalid", () => {
    for (const line of [null, 0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const [result] = results([finding({ file: "src/a.ts", line })]);
      expect(result.locations).toEqual([{ physicalLocation: { artifactLocation: { uri: "src/a.ts" } } }]);
    }
  });

  it("omits locations when there is no file", () => {
    const [result] = results([finding({ file: null, line: 4 })]);
    expect(result).not.toHaveProperty("locations");
  });

  it("normalizes relative paths and drops unsafe ones", () => {
    expect(results([finding({ file: "./src\\win//b.ts" })])[0].locations?.[0].physicalLocation.artifactLocation.uri).toBe(
      "src/win/b.ts",
    );
    for (const file of ["../secret.ts", "src/../../etc/passwd", "/etc/passwd", "C:\\repo\\a.ts", "file:///etc/passwd"]) {
      expect(results([finding({ file, line: 1 })])[0]).not.toHaveProperty("locations");
    }
  });

  it("uses a default message when the summary is blank", () => {
    expect(results([finding({ summary: "   " })])[0].message.text).toBe("CI failure");
    expect(results([finding({ summary: "", testName: "suite > case" })])[0].message.text).toBe("suite > case: CI failure");
    expect(results([finding({ testName: "  " })])[0].message.text).toBe("expected 1 to be 2");
  });

  it("sorts results by rule, uri, line and message regardless of input order", () => {
    const input = [
      finding({ ecosystem: "tsc", summary: "TS2322", file: "src/z.ts" }),
      finding({ summary: "b", file: "src/b.ts", line: 20 }),
      finding({ summary: "a", file: "src/b.ts", line: 3 }),
      finding({ summary: "no location" }),
      finding({ summary: "z", file: "src/a.ts", line: 9 }),
      finding({ summary: "y", file: "src/a.ts", line: 9 }),
      finding({ summary: "upper", file: "src/B.ts", line: 1 }),
    ];
    const summary = (r: ReturnType<typeof results>[number]) =>
      `${r.ruleId}|${r.locations?.[0].physicalLocation.artifactLocation.uri ?? "-"}|${r.message.text}`;
    const expected = [
      "pr-triage/vitest|-|no location",
      "pr-triage/vitest|src/B.ts|upper",
      "pr-triage/vitest|src/a.ts|y",
      "pr-triage/vitest|src/a.ts|z",
      "pr-triage/vitest|src/b.ts|a",
      "pr-triage/vitest|src/b.ts|b",
      "pr-triage/tsc|src/z.ts|TS2322",
    ];
    expect(results(input).map(summary)).toEqual(expected);
    expect(results([...input].reverse()).map(summary)).toEqual(expected);
  });

  it("keeps fingerprints stable across line shifts but distinct per finding", () => {
    const fp = (f: FailureFinding) => results([f])[0].partialFingerprints[FINGERPRINT_KEY];
    const base = finding({ file: "src/a.ts", line: 10 });
    expect(fp(base)).toBe(fp(finding({ file: "src/a.ts", line: 10 })));
    expect(fp(base)).toBe(fp({ ...base, line: 42 }));
    expect(fp(base)).not.toBe(fp({ ...base, file: "src/b.ts" }));
    expect(fp(base)).not.toBe(fp({ ...base, summary: "other" }));
    expect(fp(base)).not.toBe(fp({ ...base, ecosystem: "jest" }));
  });

  it("does not mutate the input or share rule objects between logs", () => {
    const input = [finding({ file: "./src/a.ts", line: 2 })];
    const snapshot = structuredClone(input);
    const first = exportTriageSarif(input);
    first.runs[0].tool.driver.rules[0].shortDescription.text = "changed";
    expect(input).toEqual(snapshot);
    expect(exportTriageSarif(input).runs[0].tool.driver.rules[0].shortDescription.text).not.toBe("changed");
  });
});

describe("exportTriageSarifJson", () => {
  it("serializes to pretty-printed JSON with a trailing newline", () => {
    const findings = [finding({ file: "src/a.ts", line: 1 })];
    const text = exportTriageSarifJson(findings, { toolVersion: "0.1.0" });
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.startsWith('{\n  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",\n  "version": "2.1.0",')).toBe(
      true,
    );
    expect(JSON.parse(text)).toEqual(exportTriageSarif(findings, { toolVersion: "0.1.0" }));
  });

  it("is byte-identical for equivalent inputs in different orders", () => {
    const input = [
      finding({ ecosystem: "eslint", summary: "no-unused-vars", file: "src/x.ts", line: 7 }),
      finding({ ecosystem: "tsc", summary: "error TS2322", file: "src/types.ts", line: 3 }),
      finding({ ecosystem: "unknown", summary: "exit code 1" }),
    ];
    expect(exportTriageSarifJson(input)).toBe(exportTriageSarifJson([...input].reverse()));
  });
});
