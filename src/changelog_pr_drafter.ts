// Keep-a-Changelog drafter for merged pull requests.
//
// Zero runtime dependencies: each merged PR title (plus any conventional
// commit summaries and "BREAKING CHANGE:" footers) becomes a changelog entry.
// Sections come from labels first, then the conventional-commit type, with
// "Changed" as the fallback. Internal tags ("[WIP]", "[skip ci]", ticket ids,
// trailing "(#123)" refs) are stripped, entries with the same normalized text
// are merged into one line listing every contributing PR, and entries are
// sorted so the same input always renders the same markdown.

export type ChangelogSection = "Added" | "Changed" | "Fixed" | "Security" | "Breaking";

/** Rendering order of the sections in the drafted markdown. */
export const CHANGELOG_SECTIONS: readonly ChangelogSection[] = [
  "Added",
  "Changed",
  "Fixed",
  "Security",
  "Breaking",
];

export interface MergedPr {
  number: number;
  title: string;
  labels?: readonly string[];
  body?: string;
  /** Commit summaries (subject lines) of the commits merged with the PR. */
  commits?: readonly string[];
}

export interface ChangelogDraftOptions {
  /** Release version for the heading. Defaults to "Unreleased". */
  version?: string;
  /** Release date (e.g. "2026-12-19"), appended to the heading when given. */
  date?: string;
}

// When one entry text lands in several sections, the most important wins.
const SECTION_PRECEDENCE: readonly ChangelogSection[] = [
  "Breaking",
  "Security",
  "Fixed",
  "Added",
  "Changed",
];

const LABEL_SECTION: Readonly<Record<string, ChangelogSection>> = {
  breaking: "Breaking",
  "breaking-change": "Breaking",
  security: "Security",
  vulnerability: "Security",
  bug: "Fixed",
  bugfix: "Fixed",
  fix: "Fixed",
  feature: "Added",
  feat: "Added",
  enhancement: "Added",
};

const SKIP_LABELS: ReadonlySet<string> = new Set([
  "internal",
  "skip-changelog",
  "no-changelog",
  "changelog-skip",
]);

/** Conventional-commit types mapped to a section; `null` means "not user-facing". */
const TYPE_SECTION: Readonly<Record<string, ChangelogSection | null>> = {
  feat: "Added",
  feature: "Added",
  fix: "Fixed",
  bugfix: "Fixed",
  security: "Security",
  sec: "Security",
  perf: "Changed",
  refactor: "Changed",
  revert: "Changed",
  deprecate: "Changed",
  chore: null,
  ci: null,
  build: null,
  docs: null,
  test: null,
  tests: null,
  style: null,
  wip: null,
};

const CONVENTIONAL = /^([a-z]+)(?:\([^)]*\))?(!)?:\s*(.*)$/i;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:\s*(.+)$/gm;

interface ParsedSubject {
  /** Section implied by the conventional type, `null` if ignored, `undefined` if none. */
  typeSection: ChangelogSection | null | undefined;
  breaking: boolean;
  text: string;
}

interface EntryDraft {
  section: ChangelogSection;
  text: string;
  prs: Set<number>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLabel(label: string): string {
  const lastPart = label.split(/[:/]/).pop() ?? "";
  return lastPart.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

/**
 * Removes internal-only markers from a one-line summary: square-bracket tags
 * (not markdown links), HTML comments and trailing PR refs such as "(#123)".
 */
export function stripInternalTags(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\[[^\]\n]*\](?!\()/g, " ")
    .replace(/(?:\s*\(#\d+\))+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSubject(subject: string): ParsedSubject {
  const firstLine = subject.split(/\r\n?|\n/)[0] ?? "";
  const stripped = stripInternalTags(firstLine);
  const match = CONVENTIONAL.exec(stripped);
  if (match === null) return { typeSection: undefined, breaking: false, text: stripped };
  const type = (match[1] ?? "").toLowerCase();
  const typeSection = Object.hasOwn(TYPE_SECTION, type) ? TYPE_SECTION[type] : undefined;
  if (typeSection === undefined) return { typeSection, breaking: false, text: stripped };
  return { typeSection, breaking: match[2] === "!", text: (match[3] ?? "").trim() };
}

/** Capitalizes the first letter and drops trailing sentence punctuation. */
function tidyText(text: string): string {
  const trimmed = text.replace(/[.;,\s]+$/, "").trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function dedupKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function labelSection(labels: readonly string[]): ChangelogSection | undefined {
  const sections = labels
    .map(normalizeLabel)
    .filter((label) => Object.hasOwn(LABEL_SECTION, label))
    .map((label) => LABEL_SECTION[label]);
  return SECTION_PRECEDENCE.find((section) => sections.includes(section));
}

function addEntry(
  entries: Map<string, EntryDraft>,
  section: ChangelogSection,
  rawText: string,
  prNumber: number,
): void {
  const text = tidyText(rawText);
  const key = dedupKey(text);
  if (key === "") return;
  const existing = entries.get(key);
  if (existing === undefined) {
    entries.set(key, { section, text, prs: new Set([prNumber]) });
    return;
  }
  existing.prs.add(prNumber);
  if (SECTION_PRECEDENCE.indexOf(section) < SECTION_PRECEDENCE.indexOf(existing.section)) {
    existing.section = section;
  }
  // Keep the lexicographically first spelling so input order never matters.
  if (compareText(text, existing.text) < 0) existing.text = text;
}

function collectPr(entries: Map<string, EntryDraft>, pr: MergedPr): void {
  const labels = pr.labels ?? [];
  if (labels.some((label) => SKIP_LABELS.has(normalizeLabel(label)))) return;

  const title = parseSubject(pr.title);
  const fromLabels = labelSection(labels);
  const titleSection = title.breaking
    ? "Breaking"
    : (fromLabels ?? (title.typeSection === undefined ? "Changed" : title.typeSection));
  if (titleSection !== null) addEntry(entries, titleSection, title.text, pr.number);

  for (const match of (pr.body ?? "").matchAll(BREAKING_FOOTER)) {
    addEntry(entries, "Breaking", stripInternalTags(match[1] ?? ""), pr.number);
  }

  for (const summary of pr.commits ?? []) {
    if (/^merge\b/i.test(summary.trim())) continue;
    const commit = parseSubject(summary);
    const section = commit.breaking ? "Breaking" : commit.typeSection;
    if (section) addEntry(entries, section, commit.text, pr.number);
  }
}

function renderEntry(entry: EntryDraft): string {
  const refs = [...entry.prs].sort((a, b) => a - b).map((n) => `#${n}`);
  return `- ${entry.text} (${refs.join(", ")})`;
}

/**
 * Drafts a Keep-a-Changelog release section from merged PRs. The output is
 * independent of input order and ends with a newline.
 */
export function draftChangelogFromPrs(
  prs: readonly MergedPr[],
  options: ChangelogDraftOptions = {},
): string {
  const entries = new Map<string, EntryDraft>();
  for (const pr of prs) collectPr(entries, pr);

  const version = options.version?.trim() || "Unreleased";
  const date = options.date?.trim();
  const heading = `## [${version}]${date ? ` - ${date}` : ""}`;

  const lines = [heading];
  for (const section of CHANGELOG_SECTIONS) {
    const sectionEntries = [...entries.values()]
      .filter((entry) => entry.section === section)
      .sort((a, b) => compareText(dedupKey(a.text), dedupKey(b.text)) || compareText(a.text, b.text));
    if (sectionEntries.length === 0) continue;
    lines.push("", `### ${section}`, "", ...sectionEntries.map(renderEntry));
  }
  if (lines.length === 1) lines.push("", "No notable changes.");
  return `${lines.join("\n")}\n`;
}
