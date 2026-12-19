// Semver dependency bump classification for package update PRs.
//
// Zero runtime dependencies. Each `from -> to` update is classified as a
// patch, minor, major, prerelease or downgrade bump and mapped to a merge
// action: low-risk stable patch/minor bumps can be auto-merged, breaking
// upgrades need full regression verification, and everything else (downgrades,
// prereleases, unparseable versions) needs a manual review. Breaking changes
// follow caret-range semantics, so in `0.x` a minor bump (and in `0.0.x` a
// patch bump) is treated as breaking. Results are sorted ordinally, so the
// same updates always produce the same report.

export type BumpKind = "patch" | "minor" | "major" | "prerelease" | "downgrade" | "unchanged" | "invalid";

export type BumpAction = "auto-merge" | "manual-review" | "full-regression";

export interface DependencyUpdate {
  name: string;
  /** Current version, e.g. `1.2.3`, `v1.2.3` or a range such as `^1.2.3`. */
  from: string;
  /** Proposed version. */
  to: string;
}

export interface DependencyBump {
  name: string;
  from: string;
  to: string;
  kind: BumpKind;
  /** True when the bump crosses a caret-range compatibility boundary. */
  breaking: boolean;
  action: BumpAction;
  reason: string;
}

export interface DependencyBumpReport {
  /** Bumps sorted by name, then from and to version text. */
  bumps: DependencyBump[];
  /** Names of packages whose bump can be merged without review. */
  autoMergeable: string[];
  /** Names of packages whose bump needs full regression verification. */
  needsFullRegression: string[];
  /** Names of packages whose bump needs a manual review. */
  needsReview: string[];
  counts: Record<BumpKind, number>;
  /** Most cautious action across all bumps; "auto-merge" for an empty update set. */
  overallAction: BumpAction;
  /** One-line human-readable verdict. */
  summary: string;
}

interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const KIND_ORDER: readonly BumpKind[] = ["patch", "minor", "major", "prerelease", "downgrade", "unchanged", "invalid"];
const ACTION_ORDER: readonly BumpAction[] = ["auto-merge", "manual-review", "full-regression"];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Parses a version, tolerating a leading `v`, `=`, `^` or `~`; null when it is not semver. */
export function parseSemver(text: string): SemVer | null {
  const match = SEMVER.exec(text.trim().replace(/^[\^~]?=?v?/, ""));
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

function compareIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b));
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return compareStrings(a, b);
}

/** Semver precedence: build metadata is ignored and a prerelease sorts before its release. */
export function compareSemver(a: SemVer, b: SemVer): number {
  const core = Math.sign(a.major - b.major) || Math.sign(a.minor - b.minor) || Math.sign(a.patch - b.patch);
  if (core !== 0) return core;
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return Math.sign(b.prerelease.length - a.prerelease.length);
  }
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i += 1) {
    const order = compareIdentifiers(a.prerelease[i], b.prerelease[i]);
    if (order !== 0) return order;
  }
  return Math.sign(a.prerelease.length - b.prerelease.length);
}

/** Caret-range compatibility: the leftmost non-zero core component must not change. */
function isBreaking(from: SemVer, to: SemVer): boolean {
  if (from.major !== to.major) return true;
  if (from.major === 0 && from.minor !== to.minor) return true;
  return from.major === 0 && from.minor === 0 && from.patch !== to.patch;
}

function classify(update: DependencyUpdate): DependencyBump {
  const base = { name: update.name, from: update.from, to: update.to };
  const from = parseSemver(update.from);
  const to = parseSemver(update.to);
  if (from === null || to === null) {
    const bad = from === null ? update.from : update.to;
    return { ...base, kind: "invalid", breaking: false, action: "manual-review", reason: `"${bad}" is not a semver version.` };
  }

  const order = compareSemver(from, to);
  if (order === 0) {
    return { ...base, kind: "unchanged", breaking: false, action: "auto-merge", reason: "Version is unchanged." };
  }
  if (order > 0) {
    return { ...base, kind: "downgrade", breaking: false, action: "manual-review", reason: "Downgrades to an older version." };
  }

  const breaking = isBreaking(from, to);
  const kind: BumpKind =
    from.major !== to.major ? "major" : from.minor !== to.minor ? "minor" : from.patch !== to.patch ? "patch" : "prerelease";
  if (breaking) {
    const scope = kind === "major" ? "Major upgrade" : `${kind === "minor" ? "Minor" : "Patch"} bump of a 0.x version`;
    return { ...base, kind, breaking, action: "full-regression", reason: `${scope} may contain breaking changes.` };
  }
  if (to.prerelease.length > 0) {
    return { ...base, kind, breaking, action: "manual-review", reason: "Target is a prerelease version." };
  }
  if (kind === "prerelease") {
    return { ...base, kind, breaking, action: "manual-review", reason: "Promotes a prerelease to its release." };
  }
  return { ...base, kind, breaking, action: "auto-merge", reason: `Backward-compatible ${kind} bump.` };
}

function compareBumps(a: DependencyBump, b: DependencyBump): number {
  return compareStrings(a.name, b.name) || compareStrings(a.from, b.from) || compareStrings(a.to, b.to);
}

function namesWith(bumps: readonly DependencyBump[], action: BumpAction): string[] {
  return [...new Set(bumps.filter((bump) => bump.action === action).map((bump) => bump.name))];
}

/** Classifies each dependency update and decides which ones are safe to auto-merge. */
export function classifyDependencyBumps(updates: readonly DependencyUpdate[]): DependencyBumpReport {
  const bumps = updates.map(classify).sort(compareBumps);
  const counts = Object.fromEntries(KIND_ORDER.map((kind) => [kind, 0])) as Record<BumpKind, number>;
  for (const bump of bumps) counts[bump.kind] += 1;
  const overallAction = bumps.reduce<BumpAction>(
    (worst, bump) => (ACTION_ORDER.indexOf(bump.action) > ACTION_ORDER.indexOf(worst) ? bump.action : worst),
    "auto-merge",
  );
  const autoMergeable = namesWith(bumps, "auto-merge");
  const needsFullRegression = namesWith(bumps, "full-regression");
  const needsReview = namesWith(bumps, "manual-review");
  const total = `${bumps.length} dependency bump${bumps.length === 1 ? "" : "s"}`;

  return {
    bumps,
    autoMergeable,
    needsFullRegression,
    needsReview,
    counts,
    overallAction,
    summary:
      overallAction === "auto-merge"
        ? `Auto-merge: ${total}, all low risk.`
        : overallAction === "full-regression"
          ? `Full regression required: ${needsFullRegression.length} breaking of ${total}.`
          : `Manual review required: ${needsReview.length} of ${total} need review.`,
  };
}
