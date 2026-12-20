import { describe, expect, it } from "vitest";
import {
  buildDependencyBumpClassifierTool,
  classifyDependencyBumps,
} from "../src/dependency_version_bump_classifier.js";

function bumpOf(before: string, after: string) {
  return classifyDependencyBumps({ pkg: before }, { pkg: after }).bumps[0];
}

describe("classifyDependencyBumps", () => {
  it("classifies stable patch, minor and major upgrades", () => {
    expect(bumpOf("1.2.3", "1.2.4")).toMatchObject({ change: "upgraded", bump: "patch", breakingRisk: false });
    expect(bumpOf("1.2.3", "1.3.0")).toMatchObject({ change: "upgraded", bump: "minor", breakingRisk: false });
    expect(bumpOf("1.2.3", "2.0.0")).toMatchObject({ change: "upgraded", bump: "major", breakingRisk: true });
  });

  it("reports none for identical versions, including equivalent range prefixes", () => {
    expect(bumpOf("1.2.3", "1.2.3")).toMatchObject({ change: "unchanged", bump: "none", breakingRisk: false });
    expect(bumpOf("^1.2.3", "v1.2.3")).toMatchObject({ change: "unchanged", bump: "none" });
    expect(bumpOf("1.2.3+build.1", "1.2.3+build.2")).toMatchObject({ change: "unchanged", bump: "none" });
  });

  it("tolerates caret, tilde and v prefixes on manifest specs", () => {
    expect(bumpOf("^1.2.3", "^1.4.0")).toMatchObject({ bump: "minor", breakingRisk: false });
    expect(bumpOf("~1.2.3", "~1.2.9")).toMatchObject({ bump: "patch", breakingRisk: false });
    expect(bumpOf("v1.0.0", "v3.0.0")).toMatchObject({ bump: "major", breakingRisk: true });
  });

  it("flags 0.x minor and 0.0.x patch bumps as breaking", () => {
    expect(bumpOf("0.3.1", "0.4.0")).toMatchObject({ bump: "minor", breakingRisk: true });
    expect(bumpOf("0.3.1", "0.3.2")).toMatchObject({ bump: "patch", breakingRisk: false });
    expect(bumpOf("0.0.1", "0.0.2")).toMatchObject({ bump: "patch", breakingRisk: true });
    expect(bumpOf("0.9.0", "1.0.0")).toMatchObject({ bump: "major", breakingRisk: true });
  });

  it("classifies downgrades by the component that changed", () => {
    expect(bumpOf("2.0.0", "1.9.9")).toMatchObject({ change: "downgraded", bump: "major", breakingRisk: true });
    expect(bumpOf("1.4.0", "1.3.0")).toMatchObject({ change: "downgraded", bump: "minor", breakingRisk: false });
    expect(bumpOf("0.4.0", "0.3.5")).toMatchObject({ change: "downgraded", bump: "minor", breakingRisk: true });
  });

  it("treats prerelease changes as patch bumps and flags prerelease targets", () => {
    expect(bumpOf("1.0.0-beta.1", "1.0.0-beta.2")).toMatchObject({ bump: "patch", breakingRisk: true });
    expect(bumpOf("1.0.0-rc.1", "1.0.0")).toMatchObject({ change: "upgraded", bump: "patch", breakingRisk: false });
    expect(bumpOf("1.2.3", "1.3.0-alpha.0")).toMatchObject({ bump: "minor", breakingRisk: true });
  });

  it("flags removed dependencies as breaking and added ones as safe", () => {
    const report = classifyDependencyBumps({ old: "1.0.0" }, { fresh: "2.0.0" });
    expect(report.bumps).toEqual([
      { name: "fresh", before: null, after: "2.0.0", change: "added", bump: "none", breakingRisk: false, reason: "Newly added dependency." },
      { name: "old", before: "1.0.0", after: null, change: "removed", bump: "none", breakingRisk: true, reason: "Dependency was removed." },
    ]);
    expect(report.breaking).toEqual(["old"]);
  });

  it("flags non-semver spec changes as unparseable with breaking risk", () => {
    expect(bumpOf("1.0.0", "latest")).toMatchObject({
      change: "unparseable",
      bump: "none",
      breakingRisk: true,
      reason: '"latest" is not a semver version.',
    });
    expect(bumpOf("workspace:*", "1.0.0")).toMatchObject({ change: "unparseable", breakingRisk: true });
    expect(bumpOf("workspace:*", "workspace:*")).toMatchObject({ change: "unchanged", breakingRisk: false });
  });

  it("builds a deterministic, name-sorted report with counts and summary", () => {
    const before = { zod: "3.22.0", react: "^17.0.2", lodash: "4.17.20", vitest: "1.6.0" };
    const after = { vitest: "1.6.0", lodash: "4.17.21", react: "^18.2.0", zod: "3.23.0" };
    const report = classifyDependencyBumps(before, after);
    expect(report.bumps.map((bump) => [bump.name, bump.bump])).toEqual([
      ["lodash", "patch"],
      ["react", "major"],
      ["vitest", "none"],
      ["zod", "minor"],
    ]);
    expect(report.counts).toEqual({ patch: 1, minor: 1, major: 1, none: 1 });
    expect(report.breaking).toEqual(["react"]);
    expect(report.hasBreakingRisk).toBe(true);
    expect(report.summary).toBe("Breaking risk: 1 of 4 dependencies (react).");
    expect(classifyDependencyBumps(after, before).bumps.map((bump) => bump.name)).toEqual(
      report.bumps.map((bump) => bump.name),
    );
  });

  it("summarizes a safe update set and an empty one", () => {
    const report = classifyDependencyBumps({ a: "1.0.0", b: "2.1.0" }, { a: "1.0.1", b: "2.2.0" });
    expect(report.hasBreakingRisk).toBe(false);
    expect(report.summary).toBe("No breaking risk across 2 dependencies: 0 major, 1 minor, 1 patch.");

    const empty = classifyDependencyBumps({}, {});
    expect(empty.bumps).toEqual([]);
    expect(empty.counts).toEqual({ patch: 0, minor: 0, major: 0, none: 0 });
    expect(empty.summary).toBe("No breaking risk across 0 dependencies: 0 major, 0 minor, 0 patch.");
  });

  it("does not mutate the input manifests", () => {
    const before = Object.freeze({ a: "1.0.0" });
    const after = Object.freeze({ a: "2.0.0" });
    classifyDependencyBumps(before, after);
    expect(before).toEqual({ a: "1.0.0" });
    expect(after).toEqual({ a: "2.0.0" });
  });
});

describe("buildDependencyBumpClassifierTool", () => {
  const tool = buildDependencyBumpClassifierTool();

  it("exposes a name and description", () => {
    expect(tool.name).toBe("dependency_version_bump_classifier");
    expect(tool.description).toContain("breaking risk");
  });

  it("runs the classifier on valid input", () => {
    const before = { a: "1.0.0" };
    const after = { a: "1.1.0" };
    expect(tool.run({ before, after })).toEqual(classifyDependencyBumps(before, after));
  });

  it("rejects malformed input", () => {
    expect(() => tool.run(null)).toThrow(TypeError);
    expect(() => tool.run({ before: {} })).toThrow("after must be an object");
    expect(() => tool.run({ before: [], after: {} })).toThrow("before must be an object");
    expect(() => tool.run({ before: { a: 1 }, after: {} })).toThrow("before.a must be a version string.");
  });
});
