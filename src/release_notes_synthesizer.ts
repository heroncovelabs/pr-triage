// Release notes synthesizer for merged pull requests.
//
// Zero runtime dependencies: each merged PR lands in exactly one category,
// chosen from its labels first and its conventional-commit type second, with
// the most important category winning when several apply. Internal chores
// (chore/ci/test/style PRs, or PRs labelled internal / skip-release-notes) are
// dropped. Entries reference their PR number and never include personal
// names: author fields are ignored and @mentions are stripped from titles.
// Entries are sorted by PR number so the same input always renders the same
// markdown.

export type ReleaseNoteCategory =
  | "Highlights"
  | "Breaking Changes"
  | "Bug Fixes"
  | "Security"
  | "Maintenance";

/** Rendering order of the categories in the release notes. */
export const RELEASE_NOTE_CATEGORIES: readonly ReleaseNoteCategory[] = [
  "Highlights",
  "Breaking Changes",
  "Bug Fixes",
  "Security",
  "Maintenance",
];

export interface ReleasePr {
  number: number;
  title: string;
  labels?: readonly string[];
  /** Only scanned for "BREAKING CHANGE:" footers; never rendered. */
  body?: string;
  /** Accepted for convenience but never rendered. */
  author?: string;
}

export interface ReleaseNotesOptions {
  /** Release version for the heading. Defaults to "Unreleased". */
  version?: string;
  /** Release date (e.g. "2026-12-19"), appended to the heading when given. */
  date?: string;
  /** Repository URL; when given, PR references become links to `<repoUrl>/pull/<n>`. */
  repoUrl?: string;
}

// When a PR matches several categories, the most important wins.
const CATEGORY_PRECEDENCE: readonly ReleaseNoteCategory[] = [
  "Breaking Changes",
  "Security",
  "Bug Fixes",
  "Highlights",
  "Maintenance",
];

const LABEL_CATEGORY: Readonly<Record<string, ReleaseNoteCategory>> = {
  breaking: "Breaking Changes",
  "breaking-change": "Breaking Changes",
  security: "Security",
  vulnerability: "Security",
  bug: "Bug Fixes",
  bugfix: "Bug Fixes",
  fix: "Bug Fixes",
  highlight: "Highlights",
  feature: "Highlights",
  feat: "Highlights",
  enhancement: "Highlights",
  maintenance: "Maintenance",
  dependencies: "Maintenance",
  refactor: "Maintenance",
  performance: "Maintenance",
  documentation: "Maintenance",
};

const INTERNAL_LABELS: ReadonlySet<string> = new Set([
  "internal",
  "chore",
  "skip-changelog",
  "no-changelog",
  "skip-release-notes",
  "no-release-notes",
]);

/** Conventional-commit types mapped to a category; `null` marks an internal chore. */
const TYPE_CATEGORY: Readonly<Record<string, ReleaseNoteCategory | null>> = {
  feat: "Highlights",
  feature: "Highlights",
  fix: "Bug Fixes",
  bugfix: "Bug Fixes",
  security: "Security",
  sec: "Security",
  perf: "Maintenance",
  refactor: "Maintenance",
  revert: "Maintenance",
  deps: "Maintenance",
  build: "Maintenance",
  docs: "Maintenance",
  chore: null,
  ci: null,
  test: null,
  tests: null,
  style: null,
  wip: null,
};

const CONVENTIONAL = /^([a-z]+)(?:\([^)]*\))?(!)?:\s*(.*)$/i;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

interface ReleaseEntry {
  category: ReleaseNoteCategory;
  number: number;
  text: string;
}

function normalizeLabel(label: string): string {
  const lastPart = label.split(/[:/]/).pop() ?? "";
  return lastPart.trim().toLowerCase().replace(/[\s_]+/g, "-");
}

/**
 * Cleans a PR title for publication: drops bracket tags, HTML comments,
 * trailing PR refs, @mentions (with a leading "by"/"thanks"), and trailing
 * punctuation, then capitalizes the first letter.
 */
export function cleanTitle(title: string): string {
  const text = (title.split(/\r\n?|\n/)[0] ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\[[^\]\n]*\](?!\()/g, " ")
    .replace(/(?:\b(?:by|thanks|thx|cc)\s+)?@[\w-]+(?:\/[\w-]+)?/gi, " ")
    .replace(/\(\s*[,\s]*\)/g, " ")
    .replace(/(?:\s*\(#\d+\))+\s*$/, "")
    .replace(/\s+/g, " ")
    .replace(/[.;,:\s-]+$/, "")
    .trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function pickCategory(candidates: readonly ReleaseNoteCategory[]): ReleaseNoteCategory | undefined {
  return CATEGORY_PRECEDENCE.find((category) => candidates.includes(category));
}

/** Returns the entry for a PR, or `undefined` if it is internal or has no text. */
function toEntry(pr: ReleasePr): ReleaseEntry | undefined {
  const labels = (pr.labels ?? []).map(normalizeLabel);
  if (labels.some((label) => INTERNAL_LABELS.has(label))) return undefined;

  const firstLine = pr.title.split(/\r\n?|\n/)[0] ?? "";
  const match = CONVENTIONAL.exec(firstLine.replace(/\[[^\]\n]*\](?!\()/g, " ").trim());
  const type = (match?.[1] ?? "").toLowerCase();
  const knownType = match !== null && Object.hasOwn(TYPE_CATEGORY, type);
  const typeCategory = knownType ? TYPE_CATEGORY[type] : undefined;

  const candidates = labels
    .filter((label) => Object.hasOwn(LABEL_CATEGORY, label))
    .map((label) => LABEL_CATEGORY[label]);
  if ((knownType && match?.[2] === "!") || BREAKING_FOOTER.test(pr.body ?? "")) {
    candidates.push("Breaking Changes");
  }

  let category = pickCategory(candidates);
  if (category === undefined) {
    if (typeCategory === null) return undefined;
    category = typeCategory ?? "Maintenance";
  }

  const text = cleanTitle(knownType ? (match?.[3] ?? "") : firstLine);
  if (text === "") return undefined;
  return { category, number: pr.number, text };
}

function renderRef(prNumber: number, repoUrl: string | undefined): string {
  return repoUrl ? `[#${prNumber}](${repoUrl}/pull/${prNumber})` : `#${prNumber}`;
}

/**
 * Synthesizes release notes markdown from merged PRs. The output is
 * independent of input order and ends with a newline.
 */
export function synthesizeReleaseNotes(
  prs: readonly ReleasePr[],
  options: ReleaseNotesOptions = {},
): string {
  const entries = prs
    .map(toEntry)
    .filter((entry): entry is ReleaseEntry => entry !== undefined)
    .sort((a, b) => a.number - b.number || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));

  const version = options.version?.trim() || "Unreleased";
  const date = options.date?.trim();
  const repoUrl = options.repoUrl?.trim().replace(/\/+$/, "") || undefined;

  const lines = [`# Release ${version}${date ? ` (${date})` : ""}`];
  for (const category of RELEASE_NOTE_CATEGORIES) {
    const items = entries.filter((entry) => entry.category === category);
    if (items.length === 0) continue;
    lines.push("", `## ${category}`, "");
    for (const item of items) lines.push(`- ${item.text} (${renderRef(item.number, repoUrl)})`);
  }
  if (lines.length === 1) lines.push("", "No user-facing changes.");
  return `${lines.join("\n")}\n`;
}
