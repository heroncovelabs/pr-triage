// Dependency version bump classification between two manifest snapshots.
//
// Zero runtime dependencies. Given the `name -> version` maps of a manifest
// before and after a change, every dependency is classified as a patch, minor,
// major or no bump and flagged when it carries breaking risk. Breaking risk
// follows caret-range semantics (in `0.x` a minor bump, and in `0.0.x` a patch
// bump, is breaking) and also covers removed dependencies, prerelease targets
// and version specs that cannot be compared. Results are sorted by name, so
// the same manifests always produce the same report.

import { compareSemver, parseSemver } from "./dependency_bump_classifier.js";

export type BumpLevel = "patch" | "minor" | "major" | "none";

export type ChangeKind = "added" | "removed" | "upgraded" | "downgraded" | "unchanged" | "unparseable";

/** Dependency name to version spec, e.g. `{ "vitest": "^1.6.0" }`. */
export type DependencyManifest = Readonly<Record<string, string>>;

export interface DependencyBumpClassification {
  name: string;
  /** Version spec before the change; null when the dependency was added. */
  before: string | null;
  /** Version spec after the change; null when the dependency was removed. */
  after: string | null;
  change: ChangeKind;
  bump: BumpLevel;
  breakingRisk: boolean;
  reason: string;
}

export interface DependencyBumpClassificationReport {
  /** One entry per dependency in either manifest, sorted by name. */
  bumps: DependencyBumpClassification[];
  counts: Record<BumpLevel, number>;
  /** Names of dependencies flagged with breaking risk. */
  breaking: string[];
  hasBreakingRisk: boolean;
  /** One-line human-readable verdict. */
  summary: string;
}

export interface DependencyBumpClassifierInput {
  before: DependencyManifest;
  after: DependencyManifest;
}

export interface DependencyBumpClassifierTool {
  name: string;
  description: string;
  /** Validates untrusted input and classifies the bumps; throws TypeError on malformed input. */
  run(input: unknown): DependencyBumpClassificationReport;
}

const BUMP_LEVELS: readonly BumpLevel[] = ["patch", "minor", "major", "none"];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function classifyOne(name: string, before: string | null, after: string | null): DependencyBumpClassification {
  const base = { name, before, after };
  if (before === null) {
    return { ...base, change: "added", bump: "none", breakingRisk: false, reason: "Newly added dependency." };
  }
  if (after === null) {
    return { ...base, change: "removed", bump: "none", breakingRisk: true, reason: "Dependency was removed." };
  }

  const from = parseSemver(before);
  const to = parseSemver(after);
  if (from === null || to === null) {
    if (before.trim() === after.trim()) {
      return { ...base, change: "unchanged", bump: "none", breakingRisk: false, reason: "Version spec is unchanged." };
    }
    const bad = from === null ? before : after;
    return { ...base, change: "unparseable", bump: "none", breakingRisk: true, reason: `"${bad}" is not a semver version.` };
  }

  const order = compareSemver(from, to);
  if (order === 0) {
    return { ...base, change: "unchanged", bump: "none", breakingRisk: false, reason: "Version is unchanged." };
  }

  // A prerelease-only change is the smallest possible step, so it counts as a patch.
  const bump: BumpLevel = from.major !== to.major ? "major" : from.minor !== to.minor ? "minor" : "patch";
  const change: ChangeKind = order < 0 ? "upgraded" : "downgraded";
  const direction = order < 0 ? "upgrade" : "downgrade";
  const low = order < 0 ? from : to;
  const crossesCaret =
    bump === "major" || (low.major === 0 && bump === "minor") || (low.major === 0 && low.minor === 0 && bump === "patch");

  if (crossesCaret) {
    const scope = bump === "major" ? "Major" : `${bump === "minor" ? "Minor" : "Patch"} 0.x`;
    return { ...base, change, bump, breakingRisk: true, reason: `${scope} ${direction} may contain breaking changes.` };
  }
  if (to.prerelease.length > 0) {
    return { ...base, change, bump, breakingRisk: true, reason: `Target ${after} is a prerelease version.` };
  }
  return { ...base, change, bump, breakingRisk: false, reason: `Backward-compatible ${bump} ${direction}.` };
}

/** Classifies every dependency in either manifest as a patch, minor, major or no bump. */
export function classifyDependencyBumps(
  before: DependencyManifest,
  after: DependencyManifest,
): DependencyBumpClassificationReport {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(compareStrings);
  const bumps = names.map((name) =>
    classifyOne(
      name,
      Object.hasOwn(before, name) ? before[name] : null,
      Object.hasOwn(after, name) ? after[name] : null,
    ),
  );
  const counts = Object.fromEntries(BUMP_LEVELS.map((level) => [level, 0])) as Record<BumpLevel, number>;
  for (const bump of bumps) counts[bump.bump] += 1;
  const breaking = bumps.filter((bump) => bump.breakingRisk).map((bump) => bump.name);
  const total = `${bumps.length} dependenc${bumps.length === 1 ? "y" : "ies"}`;

  return {
    bumps,
    counts,
    breaking,
    hasBreakingRisk: breaking.length > 0,
    summary:
      breaking.length > 0
        ? `Breaking risk: ${breaking.length} of ${total} (${breaking.join(", ")}).`
        : `No breaking risk across ${total}: ${counts.major} major, ${counts.minor} minor, ${counts.patch} patch.`,
  };
}

function assertManifest(value: unknown, field: string): asserts value is DependencyManifest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object mapping dependency names to versions.`);
  }
  for (const [name, version] of Object.entries(value)) {
    if (typeof version !== "string") {
      throw new TypeError(`${field}.${name} must be a version string.`);
    }
  }
}

/** Builds a tool wrapper around classifyDependencyBumps that validates untrusted input. */
export function buildDependencyBumpClassifierTool(): DependencyBumpClassifierTool {
  return {
    name: "dependency_version_bump_classifier",
    description:
      "Classifies dependency version changes between two manifests as patch, minor, major or none and flags breaking risk.",
    run(input: unknown): DependencyBumpClassificationReport {
      if (typeof input !== "object" || input === null) {
        throw new TypeError("Input must be an object with before and after manifests.");
      }
      const { before, after } = input as Record<string, unknown>;
      assertManifest(before, "before");
      assertManifest(after, "after");
      return classifyDependencyBumps(before, after);
    },
  };
}
