// Deterministic regression-evidence table for pull request descriptions.
//
// Zero runtime dependencies: the same rows always render the same Markdown.
// Each evidence row records one command run on the base revision and on the
// head revision of a PR. The table has a fixed header and one row per
// command, sorted by command, with a pass flag that is true when the head
// exit code is zero. When there are no rows the header is still rendered,
// followed by an explicit line stating that no regression evidence was
// recorded, so an empty table can never be mistaken for passing evidence.
//
// Rendering delegates to the sibling `markdown_table` helper, which escapes
// cells (pipes, backslashes, HTML brackets, line breaks) and pads columns to
// a common width. Inputs are treated as read-only and the output has no
// trailing newline.

import { renderMarkdownTable } from "./markdown_table.js";

/** Header row of the evidence table, in rendering order. */
export const EVIDENCE_TABLE_HEADERS: readonly string[] = [
  "Command",
  "Base exit",
  "Head exit",
  "Pass",
  "Duration (ms)",
] as const;

/** Line rendered under the header when no evidence rows were supplied. */
export const NO_EVIDENCE_LINE = "_No regression evidence recorded._";

/**
 * One command's regression evidence. Both exit codes come from the same
 * command run on the base and head revisions; `durationMs` is the head run's
 * wall-clock time in milliseconds.
 */
export class EvidenceRow {
  readonly command: string;
  /** Exit code on the base revision (any integer; `0` means the command passed). */
  readonly baseExit: number;
  /** Exit code on the head revision (any integer; `0` means the command passed). */
  readonly headExit: number;
  /** Head-run duration in milliseconds; a finite number >= 0. */
  readonly durationMs: number;

  constructor(command: string, baseExit: number, headExit: number, durationMs: number) {
    const trimmed = checkedCommand(command);
    if (!Number.isInteger(baseExit)) {
      throw new RangeError(`baseExit must be an integer exit code, got ${String(baseExit)}`);
    }
    if (!Number.isInteger(headExit)) {
      throw new RangeError(`headExit must be an integer exit code, got ${String(headExit)}`);
    }
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
      throw new RangeError(`durationMs must be a finite number >= 0, got ${String(durationMs)}`);
    }
    this.command = trimmed;
    this.baseExit = baseExit;
    this.headExit = headExit;
    this.durationMs = durationMs;
  }

  /** True when the command exited with code 0 on the head revision. */
  get passed(): boolean {
    return this.headExit === 0;
  }
}

function checkedCommand(command: unknown): string {
  if (typeof command !== "string") {
    throw new TypeError(`command must be a string, got ${typeof command}`);
  }
  const trimmed = command.trim();
  if (trimmed === "") {
    throw new RangeError("command must be a non-empty string");
  }
  return trimmed;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function describeValue(value: unknown): string {
  return value === null ? "null" : typeof value;
}

// One rendered row: the canonical command first, then the cells in header
// order. Rows are sorted on the canonical command only.
interface EvidenceEntry {
  key: string;
  cells: readonly [string, number, number, "true" | "false", number];
}

// Re-validates every row so objects that did not come from the EvidenceRow
// constructor cannot put blank or non-integer values into the table.
function toEntry(row: EvidenceRow, index: number): EvidenceEntry {
  const label = `rows[${index}]`;
  if (!isObjectLike(row)) {
    throw new TypeError(`${label} must be an EvidenceRow object, got ${describeValue(row)}`);
  }
  const { command, baseExit, headExit, durationMs } = row;
  let key: string;
  try {
    key = checkedCommand(command);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw error instanceof TypeError
      ? new TypeError(`${label}: ${reason}`)
      : new RangeError(`${label}: ${reason}`);
  }
  if (!Number.isInteger(baseExit)) {
    throw new RangeError(`${label}: baseExit must be an integer exit code, got ${String(baseExit)}`);
  }
  if (!Number.isInteger(headExit)) {
    throw new RangeError(`${label}: headExit must be an integer exit code, got ${String(headExit)}`);
  }
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
    throw new RangeError(`${label}: durationMs must be a finite number >= 0, got ${String(durationMs)}`);
  }
  return { key, cells: [key, baseExit, headExit, headExit === 0 ? "true" : "false", durationMs] };
}

/**
 * Renders the regression-evidence Markdown table for `rows`: a fixed header
 * and one row per command, sorted by command in ordinal code-point order (not
 * locale order). The pass flag is the literal `true` or `false` and is true
 * exactly when the head exit code is zero. Every input row is rendered, and
 * rows that share the same command keep their relative input order.
 *
 * With no rows the output is the table header followed by an explicit
 * no-evidence line. The output has no trailing newline.
 *
 * @throws TypeError when `rows` is not an array or an entry is not an object.
 * @throws RangeError when an entry has a blank command, a non-integer exit
 *   code, or a duration that is not a finite number >= 0.
 */
export function buildEvidenceTable(rows: readonly EvidenceRow[]): string {
  if (!Array.isArray(rows)) {
    throw new TypeError(`rows must be an array of EvidenceRow, got ${typeof rows}`);
  }
  const header = renderMarkdownTable(EVIDENCE_TABLE_HEADERS, []);
  if (rows.length === 0) return `${header}\n\n${NO_EVIDENCE_LINE}`;

  const entries = rows.map((row, index) => toEntry(row, index));
  entries.sort((a, b) => compareText(a.key, b.key));
  return renderMarkdownTable(
    EVIDENCE_TABLE_HEADERS,
    entries.map((entry) => entry.cells),
  );
}
