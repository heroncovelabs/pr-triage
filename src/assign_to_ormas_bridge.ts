// Bridge from triaged CI failures to a pre-authorization Graded fix proposal.
//
// Zero runtime dependencies. Given findings that have already been triaged
// (optionally with a classifier category), this module keeps only genuine
// regressions, derives the minimal file scope a fix may touch, the acceptance
// criteria a fix must meet, a command that verifies the fix, and a checklist a
// human must sign off before any work is authorized. Inputs are treated as
// read-only and the same input always produces the same proposal.

import type { FailureCategory } from "./classify.js";
import type { FailureEcosystem, FailureFinding } from "./types.js";

export interface TriagedRegression extends FailureFinding {
  /** Classifier verdict; findings without one are treated as code regressions. */
  category?: FailureCategory;
}

export type ProposalStatus = "awaiting_human_approval" | "no_action";

export interface ProposalCriterion {
  id: string;
  must: boolean;
  statement: string;
}

export interface ApprovalChecklistItem {
  id: string;
  item: string;
  checked: false;
}

export interface ProposedScope {
  /** Repository-relative files a fix may change, sorted and de-duplicated. */
  files: string[];
  /** Paths rejected from the scope because they are absolute or escape the repository. */
  rejectedPaths: string[];
  /** True when more files matched than `maxScopeFiles` allowed. */
  truncated: boolean;
}

export interface SkippedFinding {
  finding: TriagedRegression;
  reason: string;
}

export interface GradedFixProposal {
  schemaVersion: "0.1";
  kind: "graded_fix_proposal";
  status: ProposalStatus;
  title: string;
  regressions: TriagedRegression[];
  skipped: SkippedFinding[];
  proposedScope: ProposedScope;
  acceptanceCriteria: ProposalCriterion[];
  verifyCommand: string | null;
  approvalChecklist: ApprovalChecklistItem[];
}

export interface FixProposalOptions {
  /** Overrides the generated proposal title. */
  title?: string;
  /** Overrides the derived verify command. */
  verifyCommand?: string;
  /** Maximum files in the proposed scope (at least 1). */
  maxScopeFiles?: number;
}

export const DEFAULT_MAX_SCOPE_FILES = 10;

const REGRESSION_CATEGORIES: ReadonlySet<FailureCategory> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

const ECOSYSTEM_ORDER: readonly FailureEcosystem[] = [
  "tsc",
  "eslint",
  "vitest",
  "jest",
  "pytest",
  "unknown",
];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function isSafeRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || /^[A-Za-z]:\//.test(path)) return false;
  return !path.split("/").includes("..");
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:@=+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function compareFindings(a: TriagedRegression, b: TriagedRegression): number {
  return (
    compareStrings(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.testName ?? "", b.testName ?? "") ||
    compareStrings(a.summary, b.summary)
  );
}

function skipReason(finding: TriagedRegression): string | null {
  const category = finding.category ?? "code_regression";
  if (REGRESSION_CATEGORIES.has(category)) return null;
  return `Classified as ${category}; not a code regression.`;
}

function verifyCommandFor(ecosystem: FailureEcosystem, files: string[], tests: string[]): string | null {
  const args = files.map(shellQuote).join(" ");
  const withArgs = (base: string): string => (args ? `${base} ${args}` : base);
  switch (ecosystem) {
    case "tsc":
      return "npx tsc --noEmit";
    case "eslint":
      return withArgs("npx eslint");
    case "vitest":
      return withArgs("npx vitest run");
    case "jest":
      return withArgs("npx jest");
    case "pytest":
      return tests.length > 0 ? `python -m pytest ${tests.map(shellQuote).join(" ")}` : "python -m pytest";
    case "unknown":
      return null;
  }
}

function deriveVerifyCommand(regressions: TriagedRegression[]): string | null {
  const commands: string[] = [];
  for (const ecosystem of ECOSYSTEM_ORDER) {
    const matching = regressions.filter((r) => r.ecosystem === ecosystem);
    if (matching.length === 0) continue;
    const files = new Set<string>();
    const tests = new Set<string>();
    for (const r of matching) {
      const file = r.file === null ? "" : normalizePath(r.file);
      if (!isSafeRelativePath(file)) continue;
      files.add(file);
      tests.add(r.testName ? `${file}::${r.testName}` : file);
    }
    const command = verifyCommandFor(ecosystem, [...files].sort(compareStrings), [...tests].sort(compareStrings));
    if (command !== null) commands.push(command);
  }
  return commands.length > 0 ? commands.join(" && ") : null;
}

function buildScope(regressions: TriagedRegression[], maxFiles: number): ProposedScope {
  const files = new Set<string>();
  const rejected = new Set<string>();
  for (const r of regressions) {
    if (r.file === null) continue;
    const path = normalizePath(r.file);
    if (isSafeRelativePath(path)) files.add(path);
    else rejected.add(r.file);
  }
  const sorted = [...files].sort(compareStrings);
  return {
    files: sorted.slice(0, maxFiles),
    rejectedPaths: [...rejected].sort(compareStrings),
    truncated: sorted.length > maxFiles,
  };
}

function describeRegression(r: TriagedRegression): string {
  const location = r.file === null ? "an unknown location" : r.line === null ? r.file : `${r.file}:${r.line}`;
  const subject = r.testName ? `"${r.testName}" (${location})` : location;
  return `${subject} no longer fails: ${r.summary}`;
}

function buildCriteria(
  regressions: TriagedRegression[],
  scope: ProposedScope,
  verifyCommand: string | null,
): ProposalCriterion[] {
  const criteria: ProposalCriterion[] = regressions.map((r, index) => ({
    id: `R${index + 1}`,
    must: true,
    statement: describeRegression(r),
  }));
  if (verifyCommand !== null) {
    criteria.push({ id: "VERIFY", must: true, statement: `\`${verifyCommand}\` exits with status 0.` });
  }
  criteria.push({
    id: "SCOPE",
    must: true,
    statement:
      scope.files.length > 0
        ? `Changes stay within the proposed scope: ${scope.files.join(", ")}.`
        : "Changes are limited to the minimal set of files needed and are justified per file.",
  });
  criteria.push({ id: "NO_NEW_DEPS", must: true, statement: "No new third-party runtime dependencies are added." });
  return criteria;
}

function buildChecklist(scope: ProposedScope, verifyCommand: string | null): ApprovalChecklistItem[] {
  const items = [
    "Confirm each listed regression is real and not an environment flake.",
    "Confirm the proposed scope is the minimal set of files to change.",
    verifyCommand === null
      ? "Provide a verify command; none could be derived from the findings."
      : `Confirm \`${verifyCommand}\` is the right verify command.`,
    "Confirm the acceptance criteria are complete and testable.",
  ];
  if (scope.truncated) items.push("Review files omitted from the truncated scope.");
  if (scope.rejectedPaths.length > 0) items.push(`Review rejected paths: ${scope.rejectedPaths.join(", ")}.`);
  items.push("Authorize the fix to proceed.");
  return items.map((item, index) => ({ id: `A${index + 1}`, item, checked: false }));
}

function defaultTitle(regressions: TriagedRegression[]): string {
  if (regressions.length === 0) return "No regressions to fix";
  const noun = regressions.length === 1 ? "regression" : "regressions";
  return `Fix ${regressions.length} CI ${noun}`;
}

export function buildFixProposal(
  findings: readonly TriagedRegression[],
  options: FixProposalOptions = {},
): GradedFixProposal {
  const maxFiles = Math.max(1, Math.floor(options.maxScopeFiles ?? DEFAULT_MAX_SCOPE_FILES));
  const sorted = [...findings].sort(compareFindings);
  const regressions: TriagedRegression[] = [];
  const skipped: SkippedFinding[] = [];
  for (const finding of sorted) {
    const reason = skipReason(finding);
    if (reason === null) regressions.push(finding);
    else skipped.push({ finding, reason });
  }

  const proposedScope = buildScope(regressions, maxFiles);
  const verifyCommand =
    regressions.length === 0 ? null : (options.verifyCommand?.trim() || deriveVerifyCommand(regressions));

  return {
    schemaVersion: "0.1",
    kind: "graded_fix_proposal",
    status: regressions.length === 0 ? "no_action" : "awaiting_human_approval",
    title: options.title?.trim() || defaultTitle(regressions),
    regressions,
    skipped,
    proposedScope,
    acceptanceCriteria: regressions.length === 0 ? [] : buildCriteria(regressions, proposedScope, verifyCommand),
    verifyCommand,
    approvalChecklist: regressions.length === 0 ? [] : buildChecklist(proposedScope, verifyCommand),
  };
}
