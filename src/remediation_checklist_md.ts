// Prioritized remediation checklist for multi-failure CI triage results.
//
// Zero runtime dependencies: findings from one or more triage reports are
// grouped by a deterministic root-cause key (kind + normalized summary),
// ranked so cascading failures (build, dependency) come first, and rendered as
// a GitHub-flavored markdown checklist with one step for a human reviewer and
// one for a coding agent per root cause. Inputs are treated as read-only and
// the same input always renders the same markdown.

import type { FailureFinding, TriageReport } from "./types.js";

export type RootCauseKind =
  | "build"
  | "dependency"
  | "type"
  | "test"
  | "timeout"
  | "lint"
  | "flake"
  | "unknown";

/** Fix order: earlier kinds often cause later ones, so they are fixed first. */
export const ROOT_CAUSE_PRIORITY: readonly RootCauseKind[] = [
  "build",
  "dependency",
  "type",
  "test",
  "timeout",
  "lint",
  "flake",
  "unknown",
];

export interface RemediationLocation {
  file: string | null;
  line: number | null;
  testName: string | null;
}

export interface RemediationGroup {
  /** 1-based position in the prioritized checklist. */
  rank: number;
  kind: RootCauseKind;
  /** Normalized summary shared by every failure in the group. */
  signature: string;
  /** Representative (lexicographically first) original summary. */
  summary: string;
  /** Number of findings in the group, duplicates included. */
  failureCount: number;
  /** Unique locations sorted by file, line and test name. */
  locations: RemediationLocation[];
  humanAction: string;
  agentAction: string;
  /** Unique verify commands from the contributing reports, sorted. */
  verifyCommands: string[];
}

export interface RemediationChecklist {
  totalFailures: number;
  groups: RemediationGroup[];
}

export interface RemediationChecklistOptions {
  /** Heading text. Defaults to "Remediation checklist". */
  title?: string;
  /** Maximum locations listed per group before "+N more". Defaults to 5. */
  maxLocations?: number;
}

const KIND_LABEL: Readonly<Record<RootCauseKind, string>> = {
  build: "Build",
  dependency: "Dependency",
  type: "Type error",
  test: "Test failure",
  timeout: "Timeout",
  lint: "Lint",
  flake: "Flaky infrastructure",
  unknown: "Unclassified",
};

const HUMAN_ACTION: Readonly<Record<RootCauseKind, string>> = {
  build: "Fix the build or syntax error first; later failures may be fallout from it.",
  dependency: "Confirm the dependency or import path is correct and the lockfile is in sync.",
  type: "Decide whether the code or the type declaration is wrong before changing either.",
  test: "Check whether the assertion reflects intended behaviour or the change is a regression.",
  timeout: "Check for hangs, missing awaits, or a limit that is now too tight.",
  lint: "Confirm the lint rule still applies; prefer fixing code over disabling the rule.",
  flake: "Re-run the job; if it fails again, escalate as an infrastructure issue.",
  unknown: "Read the raw log for this failure and assign a root cause.",
};

const AGENT_ACTION: Readonly<Record<RootCauseKind, string>> = {
  build: "Repair the failing source at the listed locations so the project compiles.",
  dependency: "Fix the import or manifest entry at the listed locations without adding new dependencies.",
  type: "Make the minimal type-correct change at the listed locations.",
  test: "Fix the code under test (not the assertion) unless the expectation is wrong.",
  timeout: "Find the slow or hanging code path in the listed tests and make it complete.",
  lint: "Apply the minimal edit that satisfies the reported lint rule.",
  flake: "Do not change code; report the failure as transient.",
  unknown: "Collect more log context for the listed locations before editing.",
};

const DEFAULT_TITLE = "Remediation checklist";
const DEFAULT_MAX_LOCATIONS = 5;

// Ordered: the first matching rule wins. Infrastructure flakes precede
// timeouts so "ETIMEDOUT" is a network flake rather than a test timeout.
const TEXT_RULES: readonly { kind: RootCauseKind; pattern: RegExp }[] = [
  {
    kind: "build",
    pattern: /\b(?:SyntaxError|Transform failed|Build failed|compilation failed|Unexpected token)\b/i,
  },
  {
    kind: "dependency",
    pattern:
      /\b(?:Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|No module named|ERESOLVE|lockfile)\b/i,
  },
  {
    kind: "flake",
    pattern: /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|rate limit(?:ed)?)\b/i,
  },
  { kind: "timeout", pattern: /\b(?:timed out|timeout|deadline exceeded)\b/i },
  { kind: "type", pattern: /\bTS\d{4}\b|is not assignable to/ },
];

const ECOSYSTEM_KIND: Readonly<Record<FailureFinding["ecosystem"], RootCauseKind>> = {
  tsc: "type",
  eslint: "lint",
  vitest: "test",
  jest: "test",
  pytest: "test",
  unknown: "unknown",
};

/** Classifies a finding's root-cause kind from its summary, then its ecosystem. */
export function classifyRootCause(finding: FailureFinding): RootCauseKind {
  for (const rule of TEXT_RULES) {
    if (rule.pattern.test(finding.summary)) return rule.kind;
  }
  return ECOSYSTEM_KIND[finding.ecosystem] ?? "unknown";
}

/**
 * Normalizes a summary so failures differing only in incidental details
 * (paths, numbers, hex addresses, whitespace) share one root-cause key.
 * Only the first non-empty line is used.
 */
export function rootCauseSignature(summary: string): string {
  const firstLine = summary.split(/\r\n?|\n/).find((line) => line.trim() !== "") ?? "";
  return firstLine
    .replace(/(?:[\w.-]+\/)+[\w.-]+/g, "<path>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

interface GroupDraft {
  kind: RootCauseKind;
  signature: string;
  summaries: string[];
  failureCount: number;
  locations: Map<string, RemediationLocation>;
  verifyCommands: Set<string>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullableText(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareText(a, b);
}

function compareLocations(a: RemediationLocation, b: RemediationLocation): number {
  const byFile = compareNullableText(a.file, b.file);
  if (byFile !== 0) return byFile;
  if (a.line !== b.line) {
    if (a.line === null) return 1;
    if (b.line === null) return -1;
    return a.line - b.line;
  }
  return compareNullableText(a.testName, b.testName);
}

/** Groups findings from all reports by root cause and ranks the groups. */
export function buildRemediationChecklist(reports: readonly TriageReport[]): RemediationChecklist {
  const drafts = new Map<string, GroupDraft>();
  let totalFailures = 0;

  for (const report of reports) {
    for (const finding of report.findings) {
      totalFailures += 1;
      const kind = classifyRootCause(finding);
      const signature = rootCauseSignature(finding.summary);
      const key = `${kind}\u0000${signature}`;
      let draft = drafts.get(key);
      if (draft === undefined) {
        draft = {
          kind,
          signature,
          summaries: [],
          failureCount: 0,
          locations: new Map(),
          verifyCommands: new Set(),
        };
        drafts.set(key, draft);
      }
      draft.failureCount += 1;
      draft.summaries.push(finding.summary.trim());
      const location: RemediationLocation = {
        file: finding.file,
        line: finding.line,
        testName: finding.testName,
      };
      draft.locations.set(JSON.stringify(location), location);
      if (report.suggestedVerifyCommand) draft.verifyCommands.add(report.suggestedVerifyCommand);
    }
  }

  const ordered = [...drafts.values()].sort(
    (a, b) =>
      ROOT_CAUSE_PRIORITY.indexOf(a.kind) - ROOT_CAUSE_PRIORITY.indexOf(b.kind) ||
      b.failureCount - a.failureCount ||
      compareText(a.signature, b.signature),
  );

  const groups = ordered.map(
    (draft, index): RemediationGroup => ({
      rank: index + 1,
      kind: draft.kind,
      signature: draft.signature,
      summary: [...draft.summaries].sort(compareText)[0] ?? "",
      failureCount: draft.failureCount,
      locations: [...draft.locations.values()].sort(compareLocations),
      humanAction: HUMAN_ACTION[draft.kind],
      agentAction: AGENT_ACTION[draft.kind],
      verifyCommands: [...draft.verifyCommands].sort(compareText),
    }),
  );

  return { totalFailures, groups };
}

/** Escapes inline markdown so arbitrary text renders literally on one line. */
function escapeInline(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_{}[\]()#+!<>|~]/g, "\\$&");
}

/** Wraps text in a code span whose fence is longer than any backtick run inside. */
function codeSpan(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const longestRun = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

function formatLocation(location: RemediationLocation): string {
  const where =
    location.file === null
      ? "(unknown file)"
      : location.line === null
        ? location.file
        : `${location.file}:${location.line}`;
  const rendered = codeSpan(where);
  return location.testName ? `${rendered} (${escapeInline(location.testName)})` : rendered;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function renderGroup(group: RemediationGroup, maxLocations: number): string[] {
  const shown = group.locations.slice(0, maxLocations).map(formatLocation);
  const hidden = group.locations.length - shown.length;
  if (hidden > 0) shown.push(`+${hidden} more`);

  const lines = [
    `### ${group.rank}. ${KIND_LABEL[group.kind]}: ${escapeInline(group.summary) || "(no summary)"}`,
    "",
    `- Failures: ${group.failureCount} across ${plural(group.locations.length, "location")}`,
    `- Locations: ${shown.join(", ")}`,
    `- [ ] **Human:** ${group.humanAction}`,
    `- [ ] **Agent:** ${group.agentAction}`,
  ];
  for (const command of group.verifyCommands) {
    lines.push(`- [ ] **Verify:** ${codeSpan(command)}`);
  }
  return lines;
}

/** Renders the prioritized remediation checklist as markdown ending in a newline. */
export function renderRemediationChecklistMarkdown(
  reports: readonly TriageReport[],
  options: RemediationChecklistOptions = {},
): string {
  const title = escapeInline(options.title ?? DEFAULT_TITLE);
  const maxLocations = Math.max(1, Math.floor(options.maxLocations ?? DEFAULT_MAX_LOCATIONS));
  const checklist = buildRemediationChecklist(reports);

  if (checklist.groups.length === 0) {
    return `## ${title}\n\nNo failures to remediate.\n`;
  }

  const lines = [
    `## ${title}`,
    "",
    `${plural(checklist.totalFailures, "failure")} grouped into ${plural(
      checklist.groups.length,
      "root cause",
    )}, highest priority first.`,
  ];
  for (const group of checklist.groups) {
    lines.push("", ...renderGroup(group, maxLocations));
  }
  return `${lines.join("\n")}\n`;
}
