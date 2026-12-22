import { describe, expect, it } from "vitest";
import {
  auditCodeownersCoverage,
  type CodeownersCoverageRule,
  type CodeownersFinding,
} from "../src/codeowners_coverage_auditor.js";

describe("auditCodeownersCoverage", () => {
  it("reports nothing when every changed path has exactly one owner", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "/src/", owners: ["@acme/core"] },
      { pattern: "*.md", owners: ["@acme/docs"] },
    ];
    expect(auditCodeownersCoverage(["src/index.ts", "README.md"], rules)).toEqual([]);
  });

  it("returns an empty list for no changed paths", () => {
    expect(auditCodeownersCoverage([], [{ pattern: "*", owners: ["@a"] }])).toEqual([]);
  });

  it("reports every path as uncovered when the table is empty", () => {
    expect(auditCodeownersCoverage(["b.ts", "a.ts"], [])).toEqual([
      { kind: "uncovered", path: "a.ts", owners: [], ruleIndexes: [] },
      { kind: "uncovered", path: "b.ts", owners: [], ruleIndexes: [] },
    ]);
  });

  it("reports paths that no rule matches as uncovered", () => {
    const rules: CodeownersCoverageRule[] = [{ pattern: "/src/", owners: ["@acme/core"] }];
    expect(auditCodeownersCoverage(["src/a.ts", "scripts/build.sh"], rules)).toEqual([
      { kind: "uncovered", path: "scripts/build.sh", owners: [], ruleIndexes: [] },
    ]);
  });

  it("reports paths whose last matching rule clears ownership as uncovered", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "/src/", owners: ["@acme/core"] },
      { pattern: "/src/legacy/", owners: [] },
    ];
    expect(auditCodeownersCoverage(["src/a.ts", "src/legacy/old.ts"], rules)).toEqual([
      { kind: "uncovered", path: "src/legacy/old.ts", owners: [], ruleIndexes: [1] },
    ]);
  });

  it("treats whitespace-only owners as no owners", () => {
    const rules: CodeownersCoverageRule[] = [{ pattern: "*", owners: ["  ", ""] }];
    expect(auditCodeownersCoverage(["a.ts"], rules)).toEqual([
      { kind: "uncovered", path: "a.ts", owners: [], ruleIndexes: [0] },
    ]);
  });

  it("reports paths matched by owning rules with different owners as ambiguous", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "*", owners: ["@acme/core"] },
      { pattern: "/src/api/", owners: ["@acme/backend"] },
    ];
    expect(auditCodeownersCoverage(["src/api/users.ts", "src/web.ts"], rules)).toEqual([
      {
        kind: "ambiguous",
        path: "src/api/users.ts",
        owners: ["@acme/backend", "@acme/core"],
        ruleIndexes: [0, 1],
      },
    ]);
  });

  it("does not flag overlapping rules that declare the same owner set", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "*", owners: ["@b", "@a"] },
      { pattern: "/src/", owners: ["@a", "@b", "@a"] },
    ];
    const findings = auditCodeownersCoverage(["src/x.ts"], rules);
    expect(findings.map((f) => f.kind)).toEqual(["multi-owner"]);
  });

  it("ignores ownerless intermediate rules when checking ambiguity", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "*", owners: ["@acme/core"] },
      { pattern: "/src/", owners: [] },
      { pattern: "/src/api/", owners: ["@acme/core"] },
    ];
    expect(auditCodeownersCoverage(["src/api/a.ts"], rules)).toEqual([]);
  });

  it("reports effective rules with several owners as multi-owner", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "/docs/", owners: [" @acme/docs ", "@alice", "@acme/docs"] },
    ];
    expect(auditCodeownersCoverage(["docs/guide.md"], rules)).toEqual([
      { kind: "multi-owner", path: "docs/guide.md", owners: ["@acme/docs", "@alice"], ruleIndexes: [0] },
    ]);
  });

  it("reports both ambiguous and multi-owner findings for the same path in kind order", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "*", owners: ["@acme/core"] },
      { pattern: "/src/", owners: ["@bob", "@alice"] },
    ];
    expect(auditCodeownersCoverage(["src/a.ts"], rules)).toEqual([
      { kind: "ambiguous", path: "src/a.ts", owners: ["@acme/core", "@alice", "@bob"], ruleIndexes: [0, 1] },
      { kind: "multi-owner", path: "src/a.ts", owners: ["@alice", "@bob"], ruleIndexes: [1] },
    ]);
  });

  it("normalizes and de-duplicates changed paths", () => {
    const rules: CodeownersCoverageRule[] = [{ pattern: "/src/", owners: ["@a"] }];
    expect(
      auditCodeownersCoverage(["./lib//x.ts", "\\lib\\x.ts", " /lib/x.ts ", "", "   "], rules),
    ).toEqual([{ kind: "uncovered", path: "lib/x.ts", owners: [], ruleIndexes: [] }]);
  });

  it("sorts findings by path then kind regardless of input order", () => {
    const rules: CodeownersCoverageRule[] = [
      { pattern: "*", owners: ["@core"] },
      { pattern: "/b/", owners: ["@x", "@y"] },
      { pattern: "/c/", owners: [] },
    ];
    const paths = ["c/1.ts", "b/1.ts", "a/1.ts"];
    const expected: CodeownersFinding[] = [
      { kind: "ambiguous", path: "b/1.ts", owners: ["@core", "@x", "@y"], ruleIndexes: [0, 1] },
      { kind: "multi-owner", path: "b/1.ts", owners: ["@x", "@y"], ruleIndexes: [1] },
      { kind: "uncovered", path: "c/1.ts", owners: [], ruleIndexes: [2] },
    ];
    expect(auditCodeownersCoverage(paths, rules)).toEqual(expected);
    expect(auditCodeownersCoverage([...paths].reverse(), rules)).toEqual(expected);
  });

  it("does not mutate its inputs", () => {
    const owners = ["@b", "@a"];
    const rules: CodeownersCoverageRule[] = [{ pattern: "*", owners }];
    const paths = ["z.ts", "a.ts"];
    auditCodeownersCoverage(paths, rules);
    expect(paths).toEqual(["z.ts", "a.ts"]);
    expect(owners).toEqual(["@b", "@a"]);
  });

  it("rejects malformed inputs", () => {
    const rules: CodeownersCoverageRule[] = [{ pattern: "*", owners: ["@a"] }];
    expect(() => auditCodeownersCoverage("a.ts" as unknown as string[], rules)).toThrow(TypeError);
    expect(() => auditCodeownersCoverage([1] as unknown as string[], rules)).toThrow(/changedPaths/);
    expect(() => auditCodeownersCoverage([], {} as unknown as CodeownersCoverageRule[])).toThrow(
      /rules must be an array/,
    );
    expect(() => auditCodeownersCoverage([], [{ pattern: " ", owners: [] }])).toThrow(/rules\[0\]\.pattern/);
    expect(() =>
      auditCodeownersCoverage([], [{ pattern: "*", owners: [42] as unknown as string[] }]),
    ).toThrow(/rules\[0\]\.owners/);
  });
});
