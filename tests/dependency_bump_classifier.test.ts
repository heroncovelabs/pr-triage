import { describe, expect, it } from "vitest";
import {
  classifyDependencyBumps,
  compareSemver,
  parseSemver,
  type DependencyUpdate,
} from "../src/dependency_bump_classifier.js";

function bumpOf(from: string, to: string) {
  return classifyDependencyBumps([{ name: "pkg", from, to }]).bumps[0];
}

describe("parseSemver", () => {
  it("parses core, prerelease and ignores build metadata", () => {
    expect(parseSemver("1.2.3-rc.1+build.5")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: ["rc", "1"] });
  });

  it("tolerates v, =, caret and tilde prefixes and surrounding whitespace", () => {
    for (const text of ["v1.2.3", "=1.2.3", "^1.2.3", "~1.2.3", "  1.2.3 "]) {
      expect(parseSemver(text)).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    }
  });

  it("rejects non-semver input", () => {
    for (const text of ["", "1.2", "latest", "1.2.x", ">=1.2.3", "1.2.3-", "git+https://example.com/repo.git"]) {
      expect(parseSemver(text)).toBeNull();
    }
  });
});

describe("compareSemver", () => {
  const cmp = (a: string, b: string) => compareSemver(parseSemver(a)!, parseSemver(b)!);

  it("orders by major, minor, then patch numerically", () => {
    expect(cmp("1.10.0", "1.9.0")).toBe(1);
    expect(cmp("2.0.0", "10.0.0")).toBe(-1);
    expect(cmp("1.2.3", "1.2.3+other")).toBe(0);
  });

  it("follows semver prerelease precedence", () => {
    const ordered = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ];
    for (let i = 0; i + 1 < ordered.length; i += 1) {
      expect(cmp(ordered[i], ordered[i + 1])).toBe(-1);
      expect(cmp(ordered[i + 1], ordered[i])).toBe(1);
    }
  });
});

describe("classifyDependencyBumps", () => {
  it("auto-merges stable patch and minor bumps", () => {
    expect(bumpOf("1.2.3", "1.2.4")).toMatchObject({ kind: "patch", breaking: false, action: "auto-merge" });
    expect(bumpOf("1.2.3", "1.5.0")).toMatchObject({ kind: "minor", breaking: false, action: "auto-merge" });
    expect(bumpOf("^1.2.3", "^1.3.0")).toMatchObject({ kind: "minor", action: "auto-merge" });
  });

  it("requires full regression for major upgrades", () => {
    expect(bumpOf("1.9.9", "2.0.0")).toMatchObject({ kind: "major", breaking: true, action: "full-regression" });
    expect(bumpOf("1.2.3", "3.0.0-beta.1")).toMatchObject({ kind: "major", breaking: true, action: "full-regression" });
  });

  it("treats 0.x minor and 0.0.x patch bumps as breaking", () => {
    expect(bumpOf("0.3.1", "0.4.0")).toMatchObject({ kind: "minor", breaking: true, action: "full-regression" });
    expect(bumpOf("0.0.3", "0.0.4")).toMatchObject({ kind: "patch", breaking: true, action: "full-regression" });
    expect(bumpOf("0.3.1", "0.3.2")).toMatchObject({ kind: "patch", breaking: false, action: "auto-merge" });
  });

  it("sends prereleases to manual review", () => {
    expect(bumpOf("1.0.0-beta.1", "1.0.0-beta.2")).toMatchObject({ kind: "prerelease", action: "manual-review" });
    expect(bumpOf("1.0.0-rc.1", "1.0.0")).toMatchObject({
      kind: "prerelease",
      action: "manual-review",
      reason: "Promotes a prerelease to its release.",
    });
    expect(bumpOf("1.2.3", "1.3.0-alpha")).toMatchObject({ kind: "minor", breaking: false, action: "manual-review" });
  });

  it("sends downgrades to manual review", () => {
    expect(bumpOf("2.0.0", "1.9.0")).toMatchObject({ kind: "downgrade", breaking: false, action: "manual-review" });
    expect(bumpOf("1.0.0", "1.0.0-rc.1")).toMatchObject({ kind: "downgrade", action: "manual-review" });
  });

  it("treats identical versions, including differing build metadata, as unchanged", () => {
    expect(bumpOf("1.2.3", "v1.2.3")).toMatchObject({ kind: "unchanged", action: "auto-merge" });
    expect(bumpOf("1.2.3+a", "1.2.3+b")).toMatchObject({ kind: "unchanged", action: "auto-merge" });
  });

  it("flags unparseable versions as invalid and names the bad version", () => {
    const bump = bumpOf("1.2.3", "latest");
    expect(bump).toMatchObject({ kind: "invalid", breaking: false, action: "manual-review" });
    expect(bump.reason).toContain('"latest"');
    expect(bumpOf("workspace:*", "1.0.0").kind).toBe("invalid");
  });

  it("summarizes a mixed update set with the most cautious action", () => {
    const updates: DependencyUpdate[] = [
      { name: "zod", from: "3.22.0", to: "3.22.4" },
      { name: "react", from: "17.0.2", to: "18.2.0" },
      { name: "eslint", from: "8.50.0", to: "8.57.0" },
      { name: "vite", from: "5.0.0", to: "5.1.0-beta.0" },
      { name: "lodash", from: "4.17.21", to: "4.17.20" },
    ];
    const report = classifyDependencyBumps(updates);

    expect(report.bumps.map((bump) => bump.name)).toEqual(["eslint", "lodash", "react", "vite", "zod"]);
    expect(report.autoMergeable).toEqual(["eslint", "zod"]);
    expect(report.needsFullRegression).toEqual(["react"]);
    expect(report.needsReview).toEqual(["lodash", "vite"]);
    expect(report.counts).toEqual({
      patch: 1,
      minor: 2,
      major: 1,
      prerelease: 0,
      downgrade: 1,
      unchanged: 0,
      invalid: 0,
    });
    expect(report.overallAction).toBe("full-regression");
    expect(report.summary).toBe("Full regression required: 1 breaking of 5 dependency bumps.");
  });

  it("reports manual review when nothing is breaking but something needs review", () => {
    const report = classifyDependencyBumps([
      { name: "a", from: "1.0.0", to: "1.0.1" },
      { name: "b", from: "1.0.0", to: "0.9.0" },
    ]);
    expect(report.overallAction).toBe("manual-review");
    expect(report.summary).toBe("Manual review required: 1 of 2 dependency bumps need review.");
  });

  it("auto-merges an all low-risk or empty update set", () => {
    expect(classifyDependencyBumps([{ name: "a", from: "1.0.0", to: "1.0.1" }]).summary).toBe(
      "Auto-merge: 1 dependency bump, all low risk.",
    );
    const empty = classifyDependencyBumps([]);
    expect(empty.bumps).toEqual([]);
    expect(empty.overallAction).toBe("auto-merge");
    expect(empty.summary).toBe("Auto-merge: 0 dependency bumps, all low risk.");
  });

  it("sorts duplicate package entries deterministically and lists each name once", () => {
    const updates: DependencyUpdate[] = [
      { name: "react", from: "18.1.0", to: "18.2.0" },
      { name: "react", from: "18.0.0", to: "18.2.0" },
    ];
    const report = classifyDependencyBumps(updates);
    expect(report.bumps.map((bump) => bump.from)).toEqual(["18.0.0", "18.1.0"]);
    expect(report.autoMergeable).toEqual(["react"]);
    expect(classifyDependencyBumps([...updates].reverse())).toEqual(report);
  });

  it("does not mutate its input", () => {
    const updates: DependencyUpdate[] = [
      { name: "b", from: "1.0.0", to: "2.0.0" },
      { name: "a", from: "1.0.0", to: "1.0.1" },
    ];
    const snapshot = JSON.parse(JSON.stringify(updates));
    classifyDependencyBumps(updates);
    expect(updates).toEqual(snapshot);
  });
});
