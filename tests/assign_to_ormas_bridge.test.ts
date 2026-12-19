import { describe, expect, it } from "vitest";
import { buildFixProposal, DEFAULT_MAX_SCOPE_FILES } from "../src/assign_to_ormas_bridge.js";
import type { TriagedRegression } from "../src/assign_to_ormas_bridge.js";

function finding(overrides: Partial<TriagedRegression> = {}): TriagedRegression {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 3,
    testName: "adds",
    summary: "expected 1 to be 2",
    ...overrides,
  };
}

describe("buildFixProposal", () => {
  it("builds a full proposal for a single vitest regression", () => {
    expect(buildFixProposal([finding()])).toEqual({
      schemaVersion: "0.1",
      kind: "graded_fix_proposal",
      status: "awaiting_human_approval",
      title: "Fix 1 CI regression",
      regressions: [finding()],
      skipped: [],
      proposedScope: { files: ["tests/a.test.ts"], rejectedPaths: [], truncated: false },
      acceptanceCriteria: [
        { id: "R1", must: true, statement: '"adds" (tests/a.test.ts:3) no longer fails: expected 1 to be 2' },
        { id: "VERIFY", must: true, statement: "`npx vitest run tests/a.test.ts` exits with status 0." },
        { id: "SCOPE", must: true, statement: "Changes stay within the proposed scope: tests/a.test.ts." },
        { id: "NO_NEW_DEPS", must: true, statement: "No new third-party runtime dependencies are added." },
      ],
      verifyCommand: "npx vitest run tests/a.test.ts",
      approvalChecklist: [
        { id: "A1", item: "Confirm each listed regression is real and not an environment flake.", checked: false },
        { id: "A2", item: "Confirm the proposed scope is the minimal set of files to change.", checked: false },
        { id: "A3", item: "Confirm `npx vitest run tests/a.test.ts` is the right verify command.", checked: false },
        { id: "A4", item: "Confirm the acceptance criteria are complete and testable.", checked: false },
        { id: "A5", item: "Authorize the fix to proceed.", checked: false },
      ],
    });
  });

  it("returns a no_action proposal for empty input", () => {
    const proposal = buildFixProposal([]);
    expect(proposal.status).toBe("no_action");
    expect(proposal.title).toBe("No regressions to fix");
    expect(proposal.verifyCommand).toBeNull();
    expect(proposal.acceptanceCriteria).toEqual([]);
    expect(proposal.approvalChecklist).toEqual([]);
    expect(proposal.proposedScope).toEqual({ files: [], rejectedPaths: [], truncated: false });
  });

  it("skips flakes and timeouts but keeps regressions, type errors and lockfile issues", () => {
    const proposal = buildFixProposal([
      finding({ file: "tests/flaky.test.ts", category: "env_flake" }),
      finding({ file: "tests/slow.test.ts", category: "timeout" }),
      finding({ file: "src/a.ts", ecosystem: "tsc", testName: null, category: "type_or_lint" }),
      finding({ file: "package-lock.json", ecosystem: "unknown", testName: null, category: "dependency_or_lockfile" }),
    ]);
    expect(proposal.regressions.map((r) => r.file)).toEqual(["package-lock.json", "src/a.ts"]);
    expect(proposal.skipped).toEqual([
      {
        finding: finding({ file: "tests/flaky.test.ts", category: "env_flake" }),
        reason: "Classified as env_flake; not a code regression.",
      },
      {
        finding: finding({ file: "tests/slow.test.ts", category: "timeout" }),
        reason: "Classified as timeout; not a code regression.",
      },
    ]);
    expect(proposal.verifyCommand).toBe("npx tsc --noEmit");
  });

  it("returns no_action when every finding is skipped", () => {
    const proposal = buildFixProposal([finding({ category: "env_flake" })]);
    expect(proposal.status).toBe("no_action");
    expect(proposal.regressions).toEqual([]);
    expect(proposal.skipped).toHaveLength(1);
    expect(proposal.verifyCommand).toBeNull();
    expect(proposal.approvalChecklist).toEqual([]);
  });

  it("is deterministic regardless of input order and does not mutate input", () => {
    const input = [
      finding({ file: "tests/b.test.ts", line: 10, summary: "boom" }),
      finding({ file: "tests/a.test.ts", line: 5, summary: "fail" }),
      finding({ file: "tests/a.test.ts", line: 1, summary: "fail" }),
    ];
    const snapshot = structuredClone(input);
    const forward = buildFixProposal(input);
    const reversed = buildFixProposal([...input].reverse());
    expect(forward).toEqual(reversed);
    expect(input).toEqual(snapshot);
    expect(forward.regressions.map((r) => `${r.file}:${r.line}`)).toEqual([
      "tests/a.test.ts:1",
      "tests/a.test.ts:5",
      "tests/b.test.ts:10",
    ]);
    expect(forward.proposedScope.files).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(forward.acceptanceCriteria.map((c) => c.id)).toEqual(["R1", "R2", "R3", "VERIFY", "SCOPE", "NO_NEW_DEPS"]);
  });

  it("normalizes paths and rejects absolute or escaping paths from the scope", () => {
    const proposal = buildFixProposal([
      finding({ file: "./tests\\win.test.ts" }),
      finding({ file: "/etc/passwd" }),
      finding({ file: "../outside.ts" }),
      finding({ file: "C:\\repo\\x.ts" }),
    ]);
    expect(proposal.proposedScope.files).toEqual(["tests/win.test.ts"]);
    expect(proposal.proposedScope.rejectedPaths).toEqual(["../outside.ts", "/etc/passwd", "C:\\repo\\x.ts"]);
    expect(proposal.verifyCommand).toBe("npx vitest run tests/win.test.ts");
    expect(proposal.approvalChecklist.map((i) => i.item)).toContain(
      "Review rejected paths: ../outside.ts, /etc/passwd, C:\\repo\\x.ts.",
    );
  });

  it("truncates the scope to maxScopeFiles and flags it for review", () => {
    const findings = ["d", "c", "b", "a"].map((name) => finding({ file: `tests/${name}.test.ts` }));
    const proposal = buildFixProposal(findings, { maxScopeFiles: 2 });
    expect(proposal.proposedScope.files).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(proposal.proposedScope.truncated).toBe(true);
    expect(proposal.approvalChecklist.map((i) => i.item)).toContain("Review files omitted from the truncated scope.");
    // The verify command still covers every failing file.
    expect(proposal.verifyCommand).toBe("npx vitest run tests/a.test.ts tests/b.test.ts tests/c.test.ts tests/d.test.ts");
  });

  it("clamps maxScopeFiles to at least one and defaults sensibly", () => {
    expect(DEFAULT_MAX_SCOPE_FILES).toBe(10);
    const findings = ["a", "b"].map((name) => finding({ file: `tests/${name}.test.ts` }));
    expect(buildFixProposal(findings, { maxScopeFiles: 0 }).proposedScope.files).toEqual(["tests/a.test.ts"]);
    expect(buildFixProposal(findings).proposedScope.truncated).toBe(false);
  });

  it("derives per-ecosystem verify commands joined in a fixed order", () => {
    const proposal = buildFixProposal([
      finding({ ecosystem: "pytest", file: "tests/test_x.py", testName: "test_add" }),
      finding({ ecosystem: "jest", file: "src/b.test.js" }),
      finding({ ecosystem: "eslint", file: "src/c.ts", testName: null }),
      finding({ ecosystem: "tsc", file: "src/d.ts", testName: null }),
      finding({ ecosystem: "vitest", file: "tests/e.test.ts" }),
    ]);
    expect(proposal.verifyCommand).toBe(
      [
        "npx tsc --noEmit",
        "npx eslint src/c.ts",
        "npx vitest run tests/e.test.ts",
        "npx jest src/b.test.js",
        "python -m pytest tests/test_x.py::test_add",
      ].join(" && "),
    );
  });

  it("quotes unusual paths and test names in the verify command", () => {
    const proposal = buildFixProposal([
      finding({ ecosystem: "pytest", file: "tests/test x.py", testName: "it's ok" }),
    ]);
    expect(proposal.verifyCommand).toBe("python -m pytest 'tests/test x.py::it'\\''s ok'");
  });

  it("handles findings without a file or test name", () => {
    const proposal = buildFixProposal([finding({ file: null, line: null, testName: null, summary: "suite crashed" })]);
    expect(proposal.proposedScope.files).toEqual([]);
    expect(proposal.verifyCommand).toBe("npx vitest run");
    expect(proposal.acceptanceCriteria[0]).toEqual({
      id: "R1",
      must: true,
      statement: "an unknown location no longer fails: suite crashed",
    });
    expect(proposal.acceptanceCriteria.find((c) => c.id === "SCOPE")?.statement).toBe(
      "Changes are limited to the minimal set of files needed and are justified per file.",
    );
  });

  it("asks a human for a verify command when none can be derived", () => {
    const proposal = buildFixProposal([finding({ ecosystem: "unknown", testName: null, line: null })]);
    expect(proposal.verifyCommand).toBeNull();
    expect(proposal.acceptanceCriteria.map((c) => c.id)).toEqual(["R1", "SCOPE", "NO_NEW_DEPS"]);
    expect(proposal.acceptanceCriteria[0].statement).toBe("tests/a.test.ts no longer fails: expected 1 to be 2");
    expect(proposal.approvalChecklist[2].item).toBe(
      "Provide a verify command; none could be derived from the findings.",
    );
  });

  it("honours title and verify command overrides", () => {
    const proposal = buildFixProposal([finding()], { title: "  Fix adder  ", verifyCommand: " npm test " });
    expect(proposal.title).toBe("Fix adder");
    expect(proposal.verifyCommand).toBe("npm test");
    expect(proposal.acceptanceCriteria.find((c) => c.id === "VERIFY")?.statement).toBe(
      "`npm test` exits with status 0.",
    );
  });

  it("ignores blank overrides and pluralizes the default title", () => {
    const proposal = buildFixProposal([finding(), finding({ file: "tests/b.test.ts" })], {
      title: "   ",
      verifyCommand: "",
    });
    expect(proposal.title).toBe("Fix 2 CI regressions");
    expect(proposal.verifyCommand).toBe("npx vitest run tests/a.test.ts tests/b.test.ts");
  });

  it("leaves every checklist item unchecked so approval stays with a human", () => {
    const proposal = buildFixProposal([finding()]);
    expect(proposal.approvalChecklist.every((i) => i.checked === false)).toBe(true);
    expect(proposal.approvalChecklist.at(-1)?.item).toBe("Authorize the fix to proceed.");
  });
});
