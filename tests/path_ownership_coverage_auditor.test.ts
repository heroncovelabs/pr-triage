import { describe, expect, it } from "vitest";
import {
  auditPathOwnershipCoverage,
  type OwnershipRule,
} from "../src/path_ownership_coverage_auditor.js";

describe("auditPathOwnershipCoverage", () => {
  it("reports no gaps when every path has exactly one owner set and every rule matches", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/src/", owners: ["@acme/core"] },
      { pattern: "*.md", owners: ["@acme/docs"] },
    ];
    expect(auditPathOwnershipCoverage(["src/index.ts", "README.md"], rules)).toEqual([]);
  });

  it("reports paths that no rule matches as unowned", () => {
    const rules: OwnershipRule[] = [{ pattern: "/src/", owners: ["@acme/core"] }];
    expect(auditPathOwnershipCoverage(["src/a.ts", "scripts/build.sh"], rules)).toEqual([
      { kind: "unowned", subject: "scripts/build.sh", owners: [], ruleIndexes: [] },
    ]);
  });

  it("reports paths whose last matching rule clears ownership as unowned", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/src/", owners: ["@acme/core"] },
      { pattern: "/src/legacy/", owners: [] },
    ];
    expect(auditPathOwnershipCoverage(["src/a.ts", "src/legacy/old.ts"], rules)).toEqual([
      { kind: "unowned", subject: "src/legacy/old.ts", owners: [], ruleIndexes: [1] },
    ]);
  });

  it("reports paths matched by owning rules with different owners as multi-owned", () => {
    const rules: OwnershipRule[] = [
      { pattern: "*", owners: ["@acme/core"] },
      { pattern: "/src/api/", owners: ["@acme/backend", "@acme/api"] },
    ];
    expect(auditPathOwnershipCoverage(["src/api/users.ts", "src/web.ts"], rules)).toEqual([
      {
        kind: "multi-owned",
        subject: "src/api/users.ts",
        owners: ["@acme/api", "@acme/backend", "@acme/core"],
        ruleIndexes: [0, 1],
      },
    ]);
  });

  it("does not flag overlapping rules that declare the same owner set", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/src/", owners: ["@b", "@a"] },
      { pattern: "*.ts", owners: ["@a", "@b", "@a"] },
    ];
    expect(auditPathOwnershipCoverage(["src/index.ts"], rules)).toEqual([]);
  });

  it("does not treat co-owners of a single rule as multi-owned", () => {
    const rules: OwnershipRule[] = [{ pattern: "*", owners: ["@a", "@b"] }];
    expect(auditPathOwnershipCoverage(["src/index.ts"], rules)).toEqual([]);
  });

  it("reports rules that match no audited path as orphaned", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/src/", owners: ["@acme/core"] },
      { pattern: "/docs/", owners: ["@acme/docs", "@acme/core"] },
      { pattern: "/vendor/", owners: [] },
    ];
    expect(auditPathOwnershipCoverage(["src/a.ts"], rules)).toEqual([
      {
        kind: "orphaned",
        subject: "/docs/",
        owners: ["@acme/core", "@acme/docs"],
        ruleIndexes: [1],
      },
      { kind: "orphaned", subject: "/vendor/", owners: [], ruleIndexes: [2] },
    ]);
  });

  it("orders gaps by kind, then subject, then rule index", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/lib/", owners: ["@lib"] },
      { pattern: "/lib/", owners: ["@other"] },
      { pattern: "*.ts", owners: ["@ts"] },
      { pattern: "/zzz/", owners: ["@z"] },
      { pattern: "/aaa/", owners: ["@a"] },
    ];
    const gaps = auditPathOwnershipCoverage(["z.txt", "lib/b.ts", "a.txt", "lib/a.js"], rules);
    expect(gaps.map((gap) => [gap.kind, gap.subject, gap.ruleIndexes])).toEqual([
      ["unowned", "a.txt", []],
      ["unowned", "z.txt", []],
      ["multi-owned", "lib/a.js", [0, 1]],
      ["multi-owned", "lib/b.ts", [0, 1, 2]],
      ["orphaned", "/aaa/", [4]],
      ["orphaned", "/zzz/", [3]],
    ]);
  });

  it("orders orphaned rules with identical patterns by rule index", () => {
    const rules: OwnershipRule[] = [
      { pattern: "/x/", owners: ["@b"] },
      { pattern: "/x/", owners: ["@a"] },
    ];
    expect(auditPathOwnershipCoverage([], rules).map((gap) => gap.ruleIndexes)).toEqual([
      [0],
      [1],
    ]);
  });

  it("normalizes and de-duplicates paths before auditing", () => {
    const gaps = auditPathOwnershipCoverage(
      ["./tools/run.sh", "tools\\run.sh", "/tools//run.sh", "  ", ""],
      [],
    );
    expect(gaps).toEqual([{ kind: "unowned", subject: "tools/run.sh", owners: [], ruleIndexes: [] }]);
  });

  it("trims patterns and owners and drops blank owners", () => {
    const rules: OwnershipRule[] = [{ pattern: "  /docs/  ", owners: [" @docs ", "  "] }];
    expect(auditPathOwnershipCoverage([], rules)).toEqual([
      { kind: "orphaned", subject: "/docs/", owners: ["@docs"], ruleIndexes: [0] },
    ]);
  });

  it("returns an empty report for empty inputs", () => {
    expect(auditPathOwnershipCoverage([], [])).toEqual([]);
  });

  it("is deterministic regardless of input path order and does not mutate inputs", () => {
    const rules: OwnershipRule[] = [
      { pattern: "*", owners: ["@core"] },
      { pattern: "*.md", owners: ["@docs"] },
      { pattern: "/unused/", owners: ["@nobody"] },
    ];
    const paths = ["b.md", "a.ts", "c/d.md"];
    const snapshot = JSON.stringify({ paths, rules });
    const forward = auditPathOwnershipCoverage(paths, rules);
    const reversed = auditPathOwnershipCoverage([...paths].reverse(), rules);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify({ paths, rules })).toBe(snapshot);
  });

  it("rejects invalid paths and rules", () => {
    expect(() => auditPathOwnershipCoverage("a.ts" as never, [])).toThrow(TypeError);
    expect(() => auditPathOwnershipCoverage([1] as never, [])).toThrow(
      "paths must be an array of strings",
    );
    expect(() => auditPathOwnershipCoverage([], {} as never)).toThrow(
      "rules must be an array of rules",
    );
    expect(() => auditPathOwnershipCoverage([], [{ pattern: " ", owners: [] }])).toThrow(
      "rules[0].pattern must be a non-empty string",
    );
    expect(() =>
      auditPathOwnershipCoverage([], [{ pattern: "*", owners: [42] as never }]),
    ).toThrow("rules[0].owners must be an array of strings");
  });
});
