// Client-facing batch release notes and acceptance receipts.
//
// Zero runtime dependencies: every batch item carries only the fields a client
// should see (title, accepted flag, receipt id). `renderReleaseNotes` splits
// the accepted items from the open ones, sorts each section by title, and
// renders them as deterministic Markdown that does not depend on input order.
// `renderAcceptanceReceipt` renders a single item as deterministic Markdown
// lines with its title, accepted state and receipt id. Only these three fields
// are ever rendered, so the output never carries telemetry or personal names.

export interface BatchItem {
  title: string;
  accepted: boolean;
  receiptId: string;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Collapses a title to a single trimmed line so the list item stays intact.
function cleanTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

function cleanReceipt(receiptId: string): string {
  return receiptId.replace(/\s+/g, " ").trim();
}

function compareItems(a: BatchItem, b: BatchItem): number {
  return (
    compareStrings(cleanTitle(a.title), cleanTitle(b.title)) ||
    compareStrings(cleanReceipt(a.receiptId), cleanReceipt(b.receiptId))
  );
}

function renderListItems(items: readonly BatchItem[]): string[] {
  if (items.length === 0) return ["_None._"];
  return items.map((item) => `- ${cleanTitle(item.title)} (${cleanReceipt(item.receiptId)})`);
}

/**
 * Renders the batch release notes as Markdown. Accepted items are listed
 * under `## Accepted` and every other item under `## Open items`, each sorted
 * by title (then receipt id). The output is independent of input order and
 * ends with a newline.
 */
export function renderReleaseNotes(batchName: string, items: readonly BatchItem[]): string {
  const sorted = [...items].sort(compareItems);
  const accepted = sorted.filter((item) => item.accepted);
  const open = sorted.filter((item) => !item.accepted);

  const lines = [
    `# ${batchName.replace(/\s+/g, " ").trim()}`,
    "",
    "## Accepted",
    "",
    ...renderListItems(accepted),
    "",
    "## Open items",
    "",
    ...renderListItems(open),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Renders a single acceptance receipt as Markdown lines: the item title as a
 * heading, followed by its accepted state and receipt id. The output is
 * deterministic for the same item and ends with a newline.
 */
export function renderAcceptanceReceipt(item: BatchItem): string {
  const lines = [
    `## ${cleanTitle(item.title)}`,
    "",
    `- Accepted: ${item.accepted ? "yes" : "no"}`,
    `- Receipt ID: ${cleanReceipt(item.receiptId)}`,
  ];
  return `${lines.join("\n")}\n`;
}
