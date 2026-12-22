// Changelog synthesizer for categorized pull requests.
//
// Zero runtime dependencies: each PR record already carries its category, so
// the synthesizer only filters, cleans and groups. Internal chores (internal
// categories, or PRs labelled internal / skip-changelog) are dropped, @mentions
// are stripped from titles, and author fields are never rendered. Sections
// follow a fixed category order and entries are sorted by PR number, so the
// output never depends on input order.

export interface ChangeLogEntry {
  number: number;
  title: string;
  /** Category of the PR, matched case-insensitively (e.g. "feature", "fix"). */
  category: string;
  labels?: readonly string[];
  /** Accepted for convenience but never rendered. */
  author?: string;
}

export interface ChangeLogOptions {
  /**
   * Section order. Categories not listed here follow in alphabetical order.
   * Defaults to DEFAULT_CATEGORY_ORDER.
   */
  categoryOrder?: readonly string[];
  /** Categories treated as internal chores and dropped. Defaults to DEFAULT_INTERNAL_CATEGORIES. */
  internalCategories?: readonly string[];
  /** Labels that mark a PR as internal and drop it. Defaults to DEFAULT_INTERNAL_LABELS. */
  internalLabels?: readonly string[];
}

export interface ChangeLogItem {
  number: number;
  text: string;
}

export interface ChangeLogSection {
  /** Normalized (trimmed, lowercase) category name. */
  category: string;
  items: ChangeLogItem[];
}

export const DEFAULT_CATEGORY_ORDER: readonly string[] = [
  "breaking",
  "security",
  "feature",
  "fix",
  "performance",
  "docs",
  "dependencies",
];

export const DEFAULT_INTERNAL_CATEGORIES: readonly string[] = [
  "chore",
  "ci",
  "test",
  "style",
  "internal",
];

export const DEFAULT_INTERNAL_LABELS: readonly string[] = [
  "internal",
  "chore",
  "skip-changelog",
  "no-changelog",
];

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Removes @mentions (with a leading "by"/"thanks"/"cc") from a PR title and
 * tidies what is left: emptied parentheses, repeated whitespace and trailing
 * punctuation. Email addresses are kept. Only the first line is used.
 */
export function stripMentions(title: string): string {
  return (title.split(/\r\n?|\n/)[0] ?? "")
    .replace(/(?:\b(?:by|thanks|thx|cc)\s+)?(?<![\w.])@[\w-]+(?:\/[\w-]+)?/gi, " ")
    .replace(/\(\s*[,\s]*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[.;,:\s-]+$/, "")
    .trim();
}

/**
 * Groups categorized PRs into changelog sections. Internal chores and PRs
 * whose title is empty after stripping mentions are dropped; empty sections
 * are omitted. Throws a RangeError for a PR number that is not a positive
 * integer.
 */
export function synthesizeChangeLog(
  entries: readonly ChangeLogEntry[],
  options: ChangeLogOptions = {},
): ChangeLogSection[] {
  const order = (options.categoryOrder ?? DEFAULT_CATEGORY_ORDER).map(normalize);
  const internalCategories = new Set(
    (options.internalCategories ?? DEFAULT_INTERNAL_CATEGORIES).map(normalize),
  );
  const internalLabels = new Set((options.internalLabels ?? DEFAULT_INTERNAL_LABELS).map(normalize));

  const byCategory = new Map<string, ChangeLogItem[]>();
  for (const entry of entries) {
    if (!Number.isInteger(entry.number) || entry.number <= 0) {
      throw new RangeError(`Invalid PR number: ${entry.number}`);
    }
    const category = normalize(entry.category);
    if (category === "" || internalCategories.has(category)) continue;
    if ((entry.labels ?? []).some((label) => internalLabels.has(normalize(label)))) continue;

    const text = stripMentions(entry.title);
    if (text === "") continue;

    const items = byCategory.get(category) ?? [];
    items.push({ number: entry.number, text });
    byCategory.set(category, items);
  }

  const rank = (category: string): number => {
    const index = order.indexOf(category);
    return index === -1 ? order.length : index;
  };
  return [...byCategory.keys()]
    .sort((a, b) => rank(a) - rank(b) || compareText(a, b))
    .map((category) => ({
      category,
      items: (byCategory.get(category) ?? []).sort(
        (a, b) => a.number - b.number || compareText(a.text, b.text),
      ),
    }));
}
