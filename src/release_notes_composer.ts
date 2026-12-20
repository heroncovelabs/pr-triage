// Release notes composer for an injected set of commit records.
//
// Zero runtime dependencies: every commit is grouped into exactly one change
// kind (breaking changes win over the declared kind; unknown kinds fall into
// "other"). The section model always lists every kind in a fixed order, so the
// markdown skeleton is stable even when a section is empty. Duplicate SHAs are
// collapsed, blank subjects are skipped, and entries are sorted by scope,
// subject and SHA so the same commits always compose the same output
// regardless of input order.

export type ChangeKind = "breaking" | "feature" | "fix" | "perf" | "docs" | "chore" | "other";

export interface CommitRecord {
  sha: string;
  /** Change kind such as "feat", "fix" or "docs"; matched case-insensitively. */
  kind: string;
  subject: string;
  scope?: string;
  /** Routes the commit to the breaking section regardless of its kind. */
  breaking?: boolean;
}

export interface ReleaseNotesEntry {
  sha: string;
  shortSha: string;
  scope?: string;
  subject: string;
}

export interface ReleaseNotesSection {
  kind: ChangeKind;
  title: string;
  entries: ReleaseNotesEntry[];
}

export interface ReleaseNotesModel {
  /** One section per change kind, in rendering order, including empty ones. */
  sections: ReleaseNotesSection[];
  /** Number of distinct commits that made it into a section. */
  totalEntries: number;
  markdown: string;
}

const SECTION_TITLES: ReadonlyArray<readonly [ChangeKind, string]> = [
  ["breaking", "Breaking Changes"],
  ["feature", "Features"],
  ["fix", "Bug Fixes"],
  ["perf", "Performance"],
  ["docs", "Documentation"],
  ["chore", "Maintenance"],
  ["other", "Other Changes"],
];

const KIND_RANK: ReadonlyMap<ChangeKind, number> = new Map(
  SECTION_TITLES.map(([kind], rank) => [kind, rank]),
);

const KIND_ALIASES: Readonly<Record<string, ChangeKind>> = {
  breaking: "breaking",
  feat: "feature",
  feature: "feature",
  fix: "fix",
  bugfix: "fix",
  perf: "perf",
  performance: "perf",
  docs: "docs",
  doc: "docs",
  chore: "chore",
  build: "chore",
  ci: "chore",
  refactor: "chore",
  test: "chore",
  style: "chore",
};

const SHORT_SHA_LENGTH = 7;
const EMPTY_SECTION = "_No changes._";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function resolveKind(commit: CommitRecord): ChangeKind {
  if (commit.breaking) return "breaking";
  const kind = commit.kind.trim().toLowerCase();
  return Object.hasOwn(KIND_ALIASES, kind) ? KIND_ALIASES[kind] : "other";
}

function toEntry(commit: CommitRecord): ReleaseNotesEntry | undefined {
  const sha = commit.sha.trim().toLowerCase();
  const subject = (commit.subject.split(/\r\n?|\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  if (sha === "" || subject === "") return undefined;
  const scope = commit.scope?.trim();
  return {
    sha,
    shortSha: sha.slice(0, SHORT_SHA_LENGTH),
    ...(scope ? { scope } : {}),
    subject,
  };
}

function compareEntries(a: ReleaseNotesEntry, b: ReleaseNotesEntry): number {
  return (
    compareText(a.scope ?? "", b.scope ?? "") ||
    compareText(a.subject, b.subject) ||
    compareText(a.sha, b.sha)
  );
}

function renderEntry(entry: ReleaseNotesEntry): string {
  const scope = entry.scope ? `**${entry.scope}:** ` : "";
  return `- ${scope}${entry.subject} (${entry.shortSha})`;
}

function renderMarkdown(sections: readonly ReleaseNotesSection[]): string {
  const lines = ["# Release Notes"];
  for (const section of sections) {
    lines.push("", `## ${section.title}`, "");
    if (section.entries.length === 0) lines.push(EMPTY_SECTION);
    else lines.push(...section.entries.map(renderEntry));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Composes release notes from commit records. When a SHA appears more than
 * once, the record in the earliest section (then lowest entry order) wins, so
 * the result never depends on input order.
 */
export function composeReleaseNotes(commits: readonly CommitRecord[]): ReleaseNotesModel {
  const candidates = commits
    .map((commit) => ({ rank: KIND_RANK.get(resolveKind(commit)) ?? 0, entry: toEntry(commit) }))
    .filter((c): c is { rank: number; entry: ReleaseNotesEntry } => c.entry !== undefined)
    .sort((a, b) => a.rank - b.rank || compareEntries(a.entry, b.entry));

  const grouped: ReleaseNotesEntry[][] = SECTION_TITLES.map(() => []);
  const seen = new Set<string>();
  for (const { rank, entry } of candidates) {
    if (seen.has(entry.sha)) continue;
    seen.add(entry.sha);
    grouped[rank].push(entry);
  }

  const sections = SECTION_TITLES.map(([kind, title], rank) => ({
    kind,
    title,
    entries: grouped[rank],
  }));
  return { sections, totalEntries: seen.size, markdown: renderMarkdown(sections) };
}
