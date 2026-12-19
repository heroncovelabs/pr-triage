// PR readiness checklist validated against customizable repository gates.
//
// Zero runtime dependencies. Each gate (linked issue, tests for source changes,
// lockfile for manifest changes, no TODO/FIXME markers in added lines, size
// cap) yields a structured pass/warn/fail check. Gates can be downgraded to a
// warning or switched off per repository. Paths and details are sorted
// ordinally, so the same input always produces the same report.

import { isTestPath } from "./diff_stats.js";

export type ChecklistStatus = "pass" | "warn" | "fail";

/** How a violated gate is reported; "off" removes the gate from the report. */
export type GateSeverity = "warn" | "fail" | "off";

export type ChecklistGateId = "linked-issue" | "tests-added" | "lockfile-updated" | "no-todo-markers" | "size-cap";

export interface PrFileChange {
  path: string;
  status?: "added" | "modified" | "deleted" | "renamed";
  /** Added line count; defaults to `addedLines.length`. */
  additions?: number;
  /** Removed line count; defaults to 0. */
  deletions?: number;
  /** Content of the added lines, without the leading `+`. */
  addedLines?: readonly string[];
}

export interface PrChecklistInput {
  title?: string;
  body?: string;
  files: readonly PrFileChange[];
}

export interface PrChecklistOptions {
  /** Per-gate severity overrides; every gate defaults to "fail". */
  severity?: Partial<Record<ChecklistGateId, GateSeverity>>;
  /** Matches an issue reference in the title or body. */
  issuePattern?: RegExp;
  /** Path prefixes holding production source. */
  sourceDirs?: readonly string[];
  /** Decides whether a path is a test file. */
  isTestFile?: (path: string) => boolean;
  /** Manifest file name -> lockfile names that satisfy it (same or ancestor directory). */
  lockfiles?: Readonly<Record<string, readonly string[]>>;
  /** Markers forbidden in added lines (matched case-sensitively as whole words). */
  markers?: readonly string[];
  /** Maximum added plus deleted lines. */
  maxChangedLines?: number;
  /** Maximum number of changed files. */
  maxChangedFiles?: number;
}

export interface ChecklistCheck {
  id: ChecklistGateId;
  status: ChecklistStatus;
  message: string;
  /** Offending paths or lines, sorted; empty when the gate passes. */
  details: string[];
}

export interface PrChecklistReport {
  /** Worst status across all checks. */
  status: ChecklistStatus;
  /** True when no check failed. */
  ready: boolean;
  checks: ChecklistCheck[];
  summary: string;
}

export const DEFAULT_ISSUE_PATTERN = /(?:^|[\s(])(?:[\w.-]+\/[\w.-]+)?#\d+\b|\/issues\/\d+\b/;
export const DEFAULT_SOURCE_DIRS: readonly string[] = ["src/"];
export const DEFAULT_MARKERS: readonly string[] = ["TODO", "FIXME"];
export const DEFAULT_MAX_CHANGED_LINES = 500;
export const DEFAULT_MAX_CHANGED_FILES = 30;
export const DEFAULT_LOCKFILES: Readonly<Record<string, readonly string[]>> = {
  "package.json": ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb"],
  "Cargo.toml": ["Cargo.lock"],
  "pyproject.toml": ["poetry.lock", "uv.lock", "pdm.lock"],
  Pipfile: ["Pipfile.lock"],
  Gemfile: ["Gemfile.lock"],
  "go.mod": ["go.sum"],
  "composer.json": ["composer.lock"],
};

const GATE_ORDER: readonly ChecklistGateId[] = [
  "linked-issue",
  "tests-added",
  "lockfile-updated",
  "no-todo-markers",
  "size-cap",
];

const STATUS_RANK: Record<ChecklistStatus, number> = { pass: 0, warn: 1, fail: 2 };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function splitPath(path: string): { dir: string; base: string } {
  const slash = path.lastIndexOf("/");
  return { dir: path.slice(0, slash + 1), base: path.slice(slash + 1) };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPresent(file: PrFileChange): boolean {
  return file.status !== "deleted";
}

interface GateContext {
  input: PrChecklistInput;
  files: readonly PrFileChange[];
  options: PrChecklistOptions;
}

/** Violations found by a gate plus the messages for the passing and violated cases. */
interface GateOutcome {
  violations: string[];
  passMessage: string;
  failMessage: string;
}

function checkLinkedIssue({ input, options }: GateContext): GateOutcome {
  const pattern = options.issuePattern ?? DEFAULT_ISSUE_PATTERN;
  // Drop stateful flags so repeated calls with a shared RegExp stay deterministic.
  const matcher = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ""));
  const text = `${input.title ?? ""}\n${input.body ?? ""}`;
  return {
    violations: matcher.test(text) ? [] : ["title/body"],
    passMessage: "PR references an issue.",
    failMessage: "PR does not reference an issue in its title or body.",
  };
}

function checkTestsAdded({ files, options }: GateContext): GateOutcome {
  const sourceDirs = options.sourceDirs ?? DEFAULT_SOURCE_DIRS;
  const isTest = options.isTestFile ?? isTestPath;
  const present = files.filter(isPresent);
  const sourceChanges = present
    .map((file) => file.path)
    .filter((path) => !isTest(path) && sourceDirs.some((dir) => path.startsWith(dir)));
  const hasTests = present.some((file) => isTest(file.path));
  const missing = sourceChanges.length > 0 && !hasTests;
  return {
    violations: missing ? sortedUnique(sourceChanges) : [],
    passMessage: sourceChanges.length === 0 ? "No source changes require tests." : "Source changes come with tests.",
    failMessage: `${sourceChanges.length} source file(s) changed without any test changes.`,
  };
}

function checkLockfileUpdated({ files, options }: GateContext): GateOutcome {
  const lockfiles = options.lockfiles ?? DEFAULT_LOCKFILES;
  const changedPaths = files.map((file) => file.path);
  const stale: string[] = [];
  for (const file of files.filter(isPresent)) {
    const { dir, base } = splitPath(file.path);
    const candidates = Object.prototype.hasOwnProperty.call(lockfiles, base) ? lockfiles[base] : undefined;
    if (candidates === undefined) continue;
    // Workspaces often keep a single lockfile at an ancestor directory.
    const updated = changedPaths.some((path) => {
      const lock = splitPath(path);
      return candidates.includes(lock.base) && dir.startsWith(lock.dir);
    });
    if (!updated) stale.push(file.path);
  }
  return {
    violations: sortedUnique(stale),
    passMessage: "Lockfiles are in sync with changed manifests.",
    failMessage: `${stale.length} manifest(s) changed without a lockfile update.`,
  };
}

function checkMarkers({ files, options }: GateContext): GateOutcome {
  const markers = options.markers ?? DEFAULT_MARKERS;
  const found: string[] = [];
  if (markers.length > 0) {
    // Lookarounds instead of \b so markers ending in punctuation still match.
    const pattern = new RegExp(`(?<!\\w)(?:${markers.map(escapeRegExp).join("|")})(?!\\w)`);
    for (const file of files) {
      for (const line of file.addedLines ?? []) {
        if (pattern.test(line)) found.push(`${file.path}: ${line.trim()}`);
      }
    }
  }
  return {
    violations: sortedUnique(found),
    passMessage: `No ${markers.join("/")} markers in added lines.`,
    failMessage: `${found.length} added line(s) contain ${markers.join("/")} markers.`,
  };
}

function checkSizeCap({ files, options }: GateContext): GateOutcome {
  const maxLines = options.maxChangedLines ?? DEFAULT_MAX_CHANGED_LINES;
  const maxFiles = options.maxChangedFiles ?? DEFAULT_MAX_CHANGED_FILES;
  const changedLines = files.reduce(
    (sum, file) => sum + (file.additions ?? file.addedLines?.length ?? 0) + (file.deletions ?? 0),
    0,
  );
  const changedFiles = new Set(files.map((file) => file.path)).size;
  const violations: string[] = [];
  if (changedLines > maxLines) violations.push(`${changedLines} changed lines exceed the cap of ${maxLines}`);
  if (changedFiles > maxFiles) violations.push(`${changedFiles} changed files exceed the cap of ${maxFiles}`);
  return {
    violations,
    passMessage: `PR size (${changedLines} lines, ${changedFiles} files) is within the cap.`,
    failMessage: "PR exceeds the size cap; consider splitting it.",
  };
}

const GATES: Record<ChecklistGateId, (context: GateContext) => GateOutcome> = {
  "linked-issue": checkLinkedIssue,
  "tests-added": checkTestsAdded,
  "lockfile-updated": checkLockfileUpdated,
  "no-todo-markers": checkMarkers,
  "size-cap": checkSizeCap,
};

/** Validates a PR against the repository's readiness gates. */
export function validatePrChecklist(input: PrChecklistInput, options: PrChecklistOptions = {}): PrChecklistReport {
  const context: GateContext = { input, files: input.files, options };
  const checks: ChecklistCheck[] = [];
  for (const id of GATE_ORDER) {
    const severity = options.severity?.[id] ?? "fail";
    if (severity === "off") continue;
    const outcome = GATES[id](context);
    const violated = outcome.violations.length > 0;
    checks.push({
      id,
      status: violated ? severity : "pass",
      message: violated ? outcome.failMessage : outcome.passMessage,
      details: outcome.violations,
    });
  }

  const status = checks.reduce<ChecklistStatus>(
    (worst, check) => (STATUS_RANK[check.status] > STATUS_RANK[worst] ? check.status : worst),
    "pass",
  );
  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  return {
    status,
    ready: failed === 0,
    checks,
    summary:
      status === "pass"
        ? `PR checklist passed: ${checks.length} check(s) green.`
        : `PR checklist ${status === "fail" ? "failed" : "passed with warnings"}: ${failed} failed, ${warned} warned of ${checks.length} check(s).`,
  };
}
