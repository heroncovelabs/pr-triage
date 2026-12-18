import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/classify.js";
import { DEMO_CI_SCENARIOS, DEMO_SCENARIO_NAMES, runDemoScenario } from "../src/demo_logs.js";
import { parseUnifiedDiffStats } from "../src/diff_stats.js";
import { parseCodeowners } from "../src/owners.js";
import { parseCiLog } from "../src/parsers.js";

describe("DEMO_CI_SCENARIOS", () => {
  it("exposes the pytest, vitest, go test and tsc scenarios keyed by name", () => {
    expect(DEMO_SCENARIO_NAMES).toEqual(["pytest", "vitest", "go-test", "tsc"]);
    for (const name of DEMO_SCENARIO_NAMES) {
      const scenario = DEMO_CI_SCENARIOS[name];
      expect(scenario.name).toBe(name);
      expect(scenario.title).not.toBe("");
      expect(scenario.command).not.toBe("");
      for (const text of [scenario.log, scenario.diff, scenario.codeowners]) {
        expect(text.trim()).not.toBe("");
        expect(text.endsWith("\n")).toBe(true);
      }
    }
  });

  it("ships unified diffs with consistent hunk headers", () => {
    const changed = DEMO_SCENARIO_NAMES.map((name) => {
      const stats = parseUnifiedDiffStats(DEMO_CI_SCENARIOS[name].diff);
      return stats.files.map((file) => [file.path, file.status, file.added, file.deleted]);
    });
    expect(changed).toEqual([
      [["src/billing/invoice.py", "modified", 1, 1]],
      [["src/utils/slugify.ts", "modified", 1, 1]],
      [["internal/timeutil/duration.go", "modified", 1, 1]],
      [["src/api/types.ts", "modified", 1, 2]],
    ]);
  });

  it("ships CODEOWNERS files with a catch-all rule", () => {
    for (const name of DEMO_SCENARIO_NAMES) {
      const rules = parseCodeowners(DEMO_CI_SCENARIOS[name].codeowners);
      expect(rules.length).toBeGreaterThan(1);
      expect(rules[0].pattern).toBe("*");
    }
  });

  it("ships logs that the runner parsers recognise", () => {
    expect(parseCiLog(DEMO_CI_SCENARIOS.pytest.log).map((f) => [f.runner, f.filePath, f.testName])).toEqual([
      ["pytest", "tests/billing/test_invoice.py", "test_total_applies_discount"],
    ]);
    expect(parseCiLog(DEMO_CI_SCENARIOS.vitest.log).map((f) => [f.runner, f.filePath, f.testName])).toEqual([
      ["vitest", "tests/utils/slugify.test.ts", "slugify > collapses repeated separators"],
    ]);
    expect(parseCiLog(DEMO_CI_SCENARIOS["go-test"].log).map((f) => [f.runner, f.filePath, f.testName])).toEqual([
      ["go", null, "TestParseDuration"],
      ["go", "duration_test.go", "TestParseDuration/hours"],
    ]);
    expect(parseCiLog(DEMO_CI_SCENARIOS.tsc.log)).toEqual([]);
    expect(classifyFailure(DEMO_CI_SCENARIOS.tsc.log).category).toBe("type_or_lint");
  });

  it("is frozen so callers cannot alter the shared fixtures", () => {
    expect(Object.isFrozen(DEMO_CI_SCENARIOS)).toBe(true);
    expect(Object.isFrozen(DEMO_SCENARIO_NAMES)).toBe(true);
    for (const name of DEMO_SCENARIO_NAMES) {
      expect(Object.isFrozen(DEMO_CI_SCENARIOS[name])).toBe(true);
    }
  });
});

describe("runDemoScenario", () => {
  it("triages the pytest scenario against its diff and owners", () => {
    const result = runDemoScenario("pytest");
    expect(result.name).toBe("pytest");
    expect(result.changedFiles).toEqual(["src/billing/invoice.py"]);
    expect(result.findings).toEqual([
      {
        id: "F1",
        category: "code_regression",
        summary:
          "test_total_applies_discount: AssertionError: assert Decimal('20.00') == Decimal('18.00')",
        confidence: 0.92,
        file: "tests/billing/test_invoice.py",
        relatedFiles: ["src/billing/invoice.py"],
      },
    ]);
    expect(result.owners).toEqual([
      { path: "src/billing/invoice.py", owners: ["@acme/payments"] },
      { path: "tests/billing/test_invoice.py", owners: ["@acme/payments", "@acme/qa"] },
    ]);
    expect(result.reviewers).toEqual(["@acme/payments", "@acme/qa"]);
  });

  it("triages the vitest scenario with last-match-wins ownership", () => {
    const result = runDemoScenario("vitest");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      category: "code_regression",
      file: "tests/utils/slugify.test.ts",
      relatedFiles: ["src/utils/slugify.ts"],
    });
    expect(result.findings[0].summary).toContain("expected 'hello--world' to be 'hello-world'");
    expect(result.owners).toEqual([
      { path: "src/utils/slugify.ts", owners: ["@acme/web-platform"] },
      { path: "tests/utils/slugify.test.ts", owners: ["@acme/web-qa"] },
    ]);
    expect(result.reviewers).toEqual(["@acme/web-platform", "@acme/web-qa"]);
  });

  it("triages the go test scenario including the failing subtest", () => {
    const result = runDemoScenario("go-test");
    expect(result.changedFiles).toEqual(["internal/timeutil/duration.go"]);
    expect(result.findings.map((f) => [f.id, f.file, f.summary, f.relatedFiles])).toEqual([
      ["F1", undefined, "TestParseDuration", []],
      [
        "F2",
        "duration_test.go",
        'TestParseDuration/hours: ParseDuration("2h") = 2m0s, want 2h0m0s',
        ["internal/timeutil/duration.go"],
      ],
    ]);
    expect(result.owners).toEqual([
      { path: "duration_test.go", owners: ["@acme/scheduling", "@acme/qa"] },
      { path: "internal/timeutil/duration.go", owners: ["@acme/scheduling"] },
    ]);
    expect(result.reviewers).toEqual(["@acme/qa", "@acme/scheduling"]);
  });

  it("triages the tsc scenario through the classifier fallback", () => {
    const result = runDemoScenario("tsc");
    expect(result.findings).toEqual([
      {
        id: "F1",
        category: "type_or_lint",
        summary:
          "src/api/client.ts(42,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.",
        confidence: 0.93,
        relatedFiles: [],
      },
    ]);
    expect(result.owners).toEqual([{ path: "src/api/types.ts", owners: ["@acme/api-clients"] }]);
    expect(result.reviewers).toEqual(["@acme/api-clients"]);
  });

  it("renders a Markdown triage comment for every scenario", () => {
    for (const name of DEMO_SCENARIO_NAMES) {
      const { markdown, findings } = runDemoScenario(name);
      expect(markdown.startsWith("## PR Triage Summary\n")).toBe(true);
      expect(markdown).toContain(`**${findings.length} finding`);
      expect(markdown).not.toContain("All clear");
    }
  });

  it("is deterministic and returns fresh objects on every call", () => {
    for (const name of DEMO_SCENARIO_NAMES) {
      const first = runDemoScenario(name);
      first.findings.length = 0;
      first.owners[0].owners.push("@mutated");
      first.reviewers.push("@mutated");
      const second = runDemoScenario(name);
      expect(second).toEqual(runDemoScenario(name));
      expect(second.findings.length).toBeGreaterThan(0);
      expect(second.reviewers).not.toContain("@mutated");
      expect(second.owners[0].owners).not.toContain("@mutated");
    }
  });

  it("rejects unknown scenario names and lists the available ones", () => {
    for (const name of ["", "jest", "PyTest", " pytest", "go", "toString", "__proto__", "constructor"]) {
      expect(() => runDemoScenario(name)).toThrow(RangeError);
    }
    expect(() => runDemoScenario("cargo")).toThrow(
      'Unknown demo scenario: "cargo" (expected one of: pytest, vitest, go-test, tsc)',
    );
  });
});
