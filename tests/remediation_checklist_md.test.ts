import { describe, expect, it } from "vitest";
import {
  buildRemediationChecklist,
  classifyRootCause,
  renderRemediationChecklistMarkdown,
  rootCauseSignature,
} from "../src/remediation_checklist_md.js";
import type { FailureFinding, TriageReport } from "../src/types.js";

function finding(overrides: Partial<FailureFinding>): FailureFinding {
  return {
    ecosystem: "vitest",
    file: null,
    line: null,
    testName: null,
    summary: "",
    ...overrides,
  };
}

function report(findings: FailureFinding[], verify: string | null = null): TriageReport {
  return {
    schemaVersion: "0.1",
    ecosystem: findings[0]?.ecosystem ?? "unknown",
    findings,
    suggestedVerifyCommand: verify,
  };
}

describe("classifyRootCause", () => {
  it.each([
    ["SyntaxError: Unexpected token '}'", "vitest", "build"],
    ["Error: Cannot find module 'left-pad'", "vitest", "dependency"],
    ["ModuleNotFoundError: No module named 'requests'", "pytest", "dependency"],
    ["error TS2307: Cannot find module './x'", "tsc", "dependency"],
    ["read ECONNRESET", "vitest", "flake"],
    ["connect ETIMEDOUT 10.0.0.1:443", "jest", "flake"],
    ["Test timed out in 5000ms.", "vitest", "timeout"],
    ["error TS2322: Type 'string' is not assignable to type 'number'.", "unknown", "type"],
    ["Property 'x' does not exist", "tsc", "type"],
    ["'foo' is defined but never used", "eslint", "lint"],
    ["AssertionError: expected 1 to be 2", "pytest", "test"],
    ["something odd happened", "unknown", "unknown"],
  ] as const)("classifies %j (%s) as %s", (summary, ecosystem, kind) => {
    expect(classifyRootCause(finding({ ecosystem, summary }))).toBe(kind);
  });
});

describe("rootCauseSignature", () => {
  it("normalizes numbers, paths, hex addresses and whitespace", () => {
    expect(rootCauseSignature("  Expected 1  to be 2.5 ")).toBe("Expected <n> to be <n>");
    expect(rootCauseSignature("Cannot read src/a/b.ts at 0xDEADbeef")).toBe(
      "Cannot read <path> at <hex>",
    );
  });

  it("uses only the first non-empty line", () => {
    expect(rootCauseSignature("\r\n\nfirst line\r\nsecond line")).toBe("first line");
    expect(rootCauseSignature("")).toBe("");
  });
});

describe("buildRemediationChecklist", () => {
  it("returns an empty checklist for no reports or no findings", () => {
    expect(buildRemediationChecklist([])).toEqual({ totalFailures: 0, groups: [] });
    expect(buildRemediationChecklist([report([])])).toEqual({ totalFailures: 0, groups: [] });
  });

  it("groups findings across reports by root cause and merges verify commands", () => {
    const checklist = buildRemediationChecklist([
      report(
        [
          finding({ file: "tests/b.test.ts", line: 9, testName: "b", summary: "expected 3 to be 4" }),
          finding({ file: "tests/a.test.ts", line: 2, testName: "a", summary: "expected 1 to be 2" }),
        ],
        "npx vitest run tests/b.test.ts",
      ),
      report(
        [finding({ file: "tests/c.test.ts", line: 1, testName: "c", summary: "expected 5 to be 6" })],
        "npx vitest run tests/a.test.ts",
      ),
    ]);

    expect(checklist.totalFailures).toBe(3);
    expect(checklist.groups).toHaveLength(1);
    const [group] = checklist.groups;
    expect(group.rank).toBe(1);
    expect(group.kind).toBe("test");
    expect(group.signature).toBe("expected <n> to be <n>");
    expect(group.summary).toBe("expected 1 to be 2");
    expect(group.failureCount).toBe(3);
    expect(group.locations.map((l) => l.file)).toEqual([
      "tests/a.test.ts",
      "tests/b.test.ts",
      "tests/c.test.ts",
    ]);
    expect(group.verifyCommands).toEqual([
      "npx vitest run tests/a.test.ts",
      "npx vitest run tests/b.test.ts",
    ]);
  });

  it("ranks by root-cause priority, then failure count, then signature", () => {
    const checklist = buildRemediationChecklist([
      report([
        finding({ ecosystem: "eslint", file: "src/z.ts", line: 1, summary: "no-unused-vars" }),
        finding({ file: "tests/a.test.ts", summary: "beta failed" }),
        finding({ file: "tests/b.test.ts", summary: "alpha failed" }),
        finding({ file: "tests/c.test.ts", summary: "beta failed" }),
        finding({ ecosystem: "tsc", file: "src/y.ts", line: 4, summary: "TS2345: bad arg" }),
        finding({ file: "src/x.ts", summary: "Cannot find module 'zod'" }),
      ]),
    ]);

    expect(checklist.groups.map((g) => [g.rank, g.kind, g.signature, g.failureCount])).toEqual([
      [1, "dependency", "Cannot find module 'zod'", 1],
      [2, "type", "TS<n>: bad arg", 1],
      [3, "test", "beta failed", 2],
      [4, "test", "alpha failed", 1],
      [5, "lint", "no-unused-vars", 1],
    ]);
  });

  it("deduplicates locations but still counts every failure", () => {
    const duplicate = finding({ file: "tests/a.test.ts", line: 3, testName: "a", summary: "boom" });
    const [group] = buildRemediationChecklist([report([duplicate, { ...duplicate }])]).groups;
    expect(group.failureCount).toBe(2);
    expect(group.locations).toEqual([{ file: "tests/a.test.ts", line: 3, testName: "a" }]);
  });

  it("sorts null files and lines after known ones", () => {
    const [group] = buildRemediationChecklist([
      report([
        finding({ file: null, summary: "boom" }),
        finding({ file: "a.ts", line: null, summary: "boom" }),
        finding({ file: "a.ts", line: 7, summary: "boom" }),
      ]),
    ]).groups;
    expect(group.locations.map((l) => [l.file, l.line])).toEqual([
      ["a.ts", 7],
      ["a.ts", null],
      [null, null],
    ]);
  });

  it("is independent of input order and does not mutate inputs", () => {
    const findings = [
      finding({ file: "b.ts", summary: "Cannot find module 'x'" }),
      finding({ file: "a.ts", summary: "expected 1 to be 2" }),
      finding({ ecosystem: "eslint", file: "c.ts", summary: "semi" }),
    ];
    const snapshot = JSON.stringify(findings);
    const forward = buildRemediationChecklist([report(findings)]);
    const reversed = buildRemediationChecklist([report([...findings].reverse())]);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(findings)).toBe(snapshot);
  });
});

describe("renderRemediationChecklistMarkdown", () => {
  it("renders an explicit empty state", () => {
    expect(renderRemediationChecklistMarkdown([])).toBe(
      "## Remediation checklist\n\nNo failures to remediate.\n",
    );
  });

  it("renders a prioritized human + agent checklist", () => {
    const markdown = renderRemediationChecklistMarkdown([
      report(
        [
          finding({ file: "tests/a.test.ts", line: 5, testName: "adds", summary: "expected 1 to be 2" }),
          finding({ file: "src/index.ts", line: 1, summary: "Cannot find module 'zod'" }),
        ],
        "npx vitest run tests/a.test.ts",
      ),
    ]);

    expect(markdown).toBe(
      [
        "## Remediation checklist",
        "",
        "2 failures grouped into 2 root causes, highest priority first.",
        "",
        "### 1. Dependency: Cannot find module 'zod'",
        "",
        "- Failures: 1 across 1 location",
        "- Locations: `src/index.ts:1`",
        "- [ ] **Human:** Confirm the dependency or import path is correct and the lockfile is in sync.",
        "- [ ] **Agent:** Fix the import or manifest entry at the listed locations without adding new dependencies.",
        "- [ ] **Verify:** `npx vitest run tests/a.test.ts`",
        "",
        "### 2. Test failure: expected 1 to be 2",
        "",
        "- Failures: 1 across 1 location",
        "- Locations: `tests/a.test.ts:5` (adds)",
        "- [ ] **Human:** Check whether the assertion reflects intended behaviour or the change is a regression.",
        "- [ ] **Agent:** Fix the code under test (not the assertion) unless the expectation is wrong.",
        "- [ ] **Verify:** `npx vitest run tests/a.test.ts`",
        "",
      ].join("\n"),
    );
  });

  it("honours a custom title and truncates long location lists", () => {
    const findings = ["a", "b", "c", "d"].map((name) =>
      finding({ file: `tests/${name}.test.ts`, summary: "boom" }),
    );
    const markdown = renderRemediationChecklistMarkdown([report(findings)], {
      title: "CI fixes",
      maxLocations: 2,
    });
    expect(markdown.startsWith("## CI fixes\n")).toBe(true);
    expect(markdown).toContain(
      "- Locations: `tests/a.test.ts`, `tests/b.test.ts`, +2 more\n",
    );
    expect(markdown).not.toContain("**Verify:**");
  });

  it("escapes markdown in summaries and test names and guards code spans", () => {
    const markdown = renderRemediationChecklistMarkdown([
      report([
        finding({
          file: "weird`name.ts",
          testName: "*bold* | <b>",
          summary: "# [link](x)\nsecond line",
        }),
      ]),
    ]);
    expect(markdown).toContain("### 1. Test failure: \\# \\[link\\]\\(x\\) second line\n");
    expect(markdown).toContain("- Locations: ``weird`name.ts`` (\\*bold\\* \\| \\<b\\>)\n");
  });

  it("labels missing files and empty summaries", () => {
    const markdown = renderRemediationChecklistMarkdown([
      report([finding({ ecosystem: "unknown", summary: "   " })]),
    ]);
    expect(markdown).toContain("### 1. Unclassified: (no summary)\n");
    expect(markdown).toContain("- Locations: `(unknown file)`\n");
  });

  it("is deterministic across repeated renders", () => {
    const reports = [
      report([
        finding({ ecosystem: "tsc", file: "src/a.ts", line: 3, summary: "TS2322: nope" }),
        finding({ file: "tests/a.test.ts", summary: "Test timed out in 5000ms" }),
      ]),
    ];
    expect(renderRemediationChecklistMarkdown(reports)).toBe(
      renderRemediationChecklistMarkdown(reports),
    );
  });
});
