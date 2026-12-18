// GitHub-flavored markdown tables with escaped, column-aligned cells.
//
// Zero runtime dependencies: the same input always renders the same table.
// Cells are escaped so arbitrary text cannot break out of its cell (pipes),
// split the row (line breaks) or inject markup (HTML brackets). Columns are
// padded to a common width measured in code points, and the rendered table has
// no trailing newline.

export type MarkdownCellValue = string | number | boolean | bigint | null | undefined;

export type MarkdownTableAlignment = "left" | "center" | "right" | "none";

const ALIGNMENTS: ReadonlySet<string> = new Set(["left", "center", "right", "none"]);

// A centered delimiter (`:-:`) needs three characters.
const MIN_COLUMN_WIDTH = 3;

/**
 * Escapes a value for use inside a single GFM table cell. `null` and
 * `undefined` become an empty cell. Backslashes are escaped first so an input
 * `\|` cannot un-escape the pipe; `&`, `<` and `>` become HTML entities; every
 * line break (CRLF, CR or LF) becomes `<br>`.
 */
export function escapeMarkdownCell(value: MarkdownCellValue): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

// Counts code points so astral characters (e.g. emoji) count as one column.
function displayWidth(text: string): number {
  return Array.from(text).length;
}

function pad(text: string, width: number, alignment: MarkdownTableAlignment): string {
  const gap = width - displayWidth(text);
  if (alignment === "right") return " ".repeat(gap) + text;
  if (alignment === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + text + " ".repeat(gap - left);
  }
  return text + " ".repeat(gap);
}

function delimiter(width: number, alignment: MarkdownTableAlignment): string {
  switch (alignment) {
    case "left":
      return ":" + "-".repeat(width - 1);
    case "right":
      return "-".repeat(width - 1) + ":";
    case "center":
      return ":" + "-".repeat(width - 2) + ":";
    default:
      return "-".repeat(width);
  }
}

function resolveAlignments(
  columns: number,
  alignments: readonly MarkdownTableAlignment[] | undefined,
): MarkdownTableAlignment[] {
  const given = alignments ?? [];
  if (given.length > columns) {
    throw new RangeError(`expected at most ${columns} alignments, got ${given.length}`);
  }
  for (const alignment of given) {
    if (!ALIGNMENTS.has(alignment)) throw new RangeError(`unknown alignment: ${String(alignment)}`);
  }
  return Array.from({ length: columns }, (_, i) => given[i] ?? "none");
}

function formatRow(cells: readonly string[], widths: readonly number[], alignments: readonly MarkdownTableAlignment[]): string {
  return `| ${cells.map((cell, i) => pad(cell, widths[i], alignments[i])).join(" | ")} |`;
}

/**
 * Renders a GFM table. Rows shorter than `headers` are padded with empty
 * cells; rows longer than `headers` are rejected. Missing alignments default
 * to `"none"`. Throws a RangeError when there are no headers, too many
 * alignments, an unknown alignment, or a row wider than the header.
 */
export function renderMarkdownTable(
  headers: readonly MarkdownCellValue[],
  rows: readonly (readonly MarkdownCellValue[])[],
  alignments?: readonly MarkdownTableAlignment[],
): string {
  const columns = headers.length;
  if (columns === 0) throw new RangeError("a markdown table needs at least one header");
  const resolved = resolveAlignments(columns, alignments);

  const header = headers.map(escapeMarkdownCell);
  const body = rows.map((row, r) => {
    if (row.length > columns) {
      throw new RangeError(`row ${r} has ${row.length} cells but the table has ${columns} columns`);
    }
    return Array.from({ length: columns }, (_, i) => escapeMarkdownCell(row[i]));
  });

  const widths = header.map((cell, i) =>
    body.reduce((width, row) => Math.max(width, displayWidth(row[i])), Math.max(MIN_COLUMN_WIDTH, displayWidth(cell))),
  );

  return [
    formatRow(header, widths, resolved),
    `| ${widths.map((width, i) => delimiter(width, resolved[i])).join(" | ")} |`,
    ...body.map((row) => formatRow(row, widths, resolved)),
  ].join("\n");
}
