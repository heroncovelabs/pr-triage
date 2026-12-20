import { describe, expect, it } from "vitest";
import {
  buildEvidenceTable,
  EVIDENCE_TABLE_HEADERS,
  EvidenceRow,
  NO_EVIDENCE_LINE,
} from "../src/regression_evidence_table_builder.js";

function row(
  command: string,
  baseExit: number,
  headExit: number,
  durationMs: number,
): EvidenceRow {
  return new EvidenceRow(command, baseExit, headExit, durationMs);
}

// First cell of each data line, trimmed, so sorting tests can compare command
// names without depending on column padding.
function commandCells(markdown: string): string[] {
  return markdown
    .split("\n")
    .slice(2)
    .map((line) => (line.split(" | ")[0] ?? "").replace(/^\| /, "").trim());
}

const PASSING: EvidenceRow[] = [
  row("npx vitest run tests/smoke.test.ts", 0, 0, 120),
  row("npm run typecheck", 0, 0, 850),
];

describe("EvidenceRow", () => {
  it("stores the command, exit codes and duration", () => {
    const evidence = new EvidenceRow("npx vitest run", 0, 1, 42.5);
    expect(evidence.command).toBe("npx vitest run");
    expect(evidence.baseExit).toBe(0);
    expect(evidence.headExit).toBe(1);
    expect(evidence.durationMs).toBe(42.5);
  });

  it("trims surrounding whitespace from the command", () => {
    expect(new EvidenceRow(" \t npx vitest run \n", 0, 0, 0).command).toBe("npx vitest run");
  });

  it("derives passed from the head exit code only", () => {
    expect(new EvidenceRow("cmd", 0, 0, 1).passed).toBe(true);
    expect(new EvidenceRow("cmd", 1, 0, 1).passed).toBe(true);
    expect(new EvidenceRow("cmd", 0, 1, 1).passed).toBe(false);
    expect(new EvidenceRow("cmd", 0, 2, 1).passed).toBe(false);
    expect(new EvidenceRow("cmd", 0, -1, 1).passed).toBe(false);
  });

  it("accepts any integer exit code and a zero duration", () => {
    expect(new EvidenceRow("cmd", 0, -1, 0)).toMatchObject({ baseExit: 0, headExit: -1, durationMs: 0 });
    expect(new EvidenceRow("cmd", 7, 137, 1.25)).toMatchObject({ baseExit: 7, headExit: 137, durationMs: 1.25 });
  });

  it("rejects commands that are blank or not strings", () => {
    expect(() => new EvidenceRow("", 0, 0, 1)).toThrow(RangeError);
    expect(() => new EvidenceRow("   \t\n", 0, 0, 1)).toThrow(/command must be a non-empty string/);
    expect(() => new EvidenceRow(42 as unknown as string, 0, 0, 1)).toThrow(TypeError);
    expect(() => new EvidenceRow(undefined as unknown as string, 0, 0, 1)).toThrow(TypeError);
  });

  it("rejects non-integer exit codes", () => {
    expect(() => new EvidenceRow("cmd", 0.5, 0, 1)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, 1.5, 1)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", Number.NaN, 0, 1)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, Number.POSITIVE_INFINITY, 1)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", "0" as unknown as number, 0, 1)).toThrow(RangeError);
  });

  it("rejects durations that are negative, non-finite or not numbers", () => {
    expect(() => new EvidenceRow("cmd", 0, 0, -1)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, 0, -0.5)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, 0, Number.NaN)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, 0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => new EvidenceRow("cmd", 0, 0, "12" as unknown as number)).toThrow(RangeError);
  });
});

describe("buildEvidenceTable", () => {
  it("renders the deterministic header and one row per command as exact Markdown", () => {
    expect(buildEvidenceTable(PASSING)).toBe(
      [
        "| Command                            | Base exit | Head exit | Pass | Duration (ms) |",
        "| ---------------------------------- | --------- | --------- | ---- | ------------- |",
        "| npm run typecheck                  | 0         | 0         | true | 850           |",
        "| npx vitest run tests/smoke.test.ts | 0         | 0         | true | 120           |",
      ].join("\n"),
    );
  });

  it("keeps the header stable when the rows change", () => {
    const lines = buildEvidenceTable(PASSING).split("\n");
    const other = buildEvidenceTable([row("npm test", 1, 0, 7)]).split("\n");
    expect(lines[0]).toBe("| Command                            | Base exit | Head exit | Pass | Duration (ms) |");
    expect(lines[1]).toBe("| ---------------------------------- | --------- | --------- | ---- | ------------- |");
    expect(other).toEqual([
      "| Command  | Base exit | Head exit | Pass | Duration (ms) |",
      "| -------- | --------- | --------- | ---- | ------------- |",
      "| npm test | 1         | 0         | true | 7             |",
    ]);
  });

  it("sets the pass flag from the head exit code only", () => {
    const table = buildEvidenceTable([
      row("cmd pass->pass", 0, 0, 10),
      row("cmd fail->pass", 1, 0, 10),
      row("cmd pass->fail", 0, 1, 10),
      row("cmd fail->fail", 2, 2, 10),
      row("cmd signal", 0, 137, 10),
    ]);
    expect(table).toBe(
      [
        "| Command           | Base exit | Head exit | Pass  | Duration (ms) |",
        "| ----------------- | --------- | --------- | ----- | ------------- |",
        "| cmd fail-&gt;fail | 2         | 2         | false | 10            |",
        "| cmd fail-&gt;pass | 1         | 0         | true  | 10            |",
        "| cmd pass-&gt;fail | 0         | 1         | false | 10            |",
        "| cmd pass-&gt;pass | 0         | 0         | true  | 10            |",
        "| cmd signal        | 0         | 137       | false | 10            |",
      ].join("\n"),
    );
  });

  it("keeps the base exit code as evidence alongside the pass flag", () => {
    expect(buildEvidenceTable([row("x", 2, 0, 5)]).split("\n")[2]).toBe("| x       | 2         | 0         | true | 5             |");
  });

  it("sorts rows by command in ordinal code-point order", () => {
    const table = buildEvidenceTable([
      row("npm test", 0, 0, 1),
      row("Zeta", 0, 0, 1),
      row("alpha", 0, 0, 1),
      row("Beta", 0, 0, 1),
      row("npm run build", 0, 0, 1),
      row("npm-a", 0, 0, 1),
    ]);
    expect(commandCells(table)).toEqual([
      "Beta",
      "Zeta",
      "alpha",
      "npm run build",
      "npm test",
      "npm-a",
    ]);
  });

  it("produces the same output whatever the input order (sorting is not locale dependent)", () => {
    const rows = [
      row("b", 0, 0, 3),
      row("A", 1, 1, 2),
      row("a", 0, 2, 1),
      row("c", 1, 0, 1),
      row("é", 0, 0, 0),
    ];
    const forward = buildEvidenceTable(rows);
    const permutations = [
      [...rows].reverse(),
      [rows[2], rows[4], rows[0], rows[3], rows[1]],
      [rows[4], rows[3], rows[2], rows[1], rows[0]],
      [rows[1], rows[0], rows[3], rows[2], rows[4]],
    ];
    for (const permutation of permutations) expect(buildEvidenceTable(permutation)).toBe(forward);
    expect(commandCells(forward)).toEqual(["A", "a", "b", "c", "é"]);
  });

  it("keeps one row per input row and preserves input order for duplicate commands", () => {
    const duplicates = [
      row("npm test", 1, 0, 10),
      row("npm test", 0, 0, 5),
      row("npm test", 0, 1, 10),
      row("npm run typecheck", 0, 0, 300),
    ];
    const table = buildEvidenceTable(duplicates);
    expect(table).toBe(
      [
        "| Command           | Base exit | Head exit | Pass  | Duration (ms) |",
        "| ----------------- | --------- | --------- | ----- | ------------- |",
        "| npm run typecheck | 0         | 0         | true  | 300           |",
        "| npm test          | 1         | 0         | true  | 10            |",
        "| npm test          | 0         | 0         | true  | 5             |",
        "| npm test          | 0         | 1         | false | 10            |",
      ].join("\n"),
    );
    expect(buildEvidenceTable([...duplicates].reverse())).not.toBe(table);
  });

  it("renders the header followed by an explicit no-evidence line for empty input", () => {
    const table = buildEvidenceTable([]);
    expect(table).toBe(
      [
        "| Command | Base exit | Head exit | Pass | Duration (ms) |",
        "| ------- | --------- | --------- | ---- | ------------- |",
        "",
        "_No regression evidence recorded._",
      ].join("\n"),
    );
    expect(NO_EVIDENCE_LINE).toBe("_No regression evidence recorded._");
  });

  it("does not render the no-evidence line when there is at least one row", () => {
    const table = buildEvidenceTable(PASSING);
    expect(table).not.toContain(NO_EVIDENCE_LINE);
    expect(table).not.toContain("No regression evidence");
  });

  it("exports the header columns in rendering order", () => {
    expect(EVIDENCE_TABLE_HEADERS).toEqual(["Command", "Base exit", "Head exit", "Pass", "Duration (ms)"]);
    expect(buildEvidenceTable([]).split("\n")[0]).toContain("| Command |");
  });

  it("escapes pipes, backslashes and line breaks in command names", () => {
    const table = buildEvidenceTable([
      row("echo a|b", 0, 0, 1),
      row("a\\|b", 0, 0, 1),
      row("line1\nline2", 0, 0, 1),
    ]);
    expect(table).toBe(
      [
        "| Command        | Base exit | Head exit | Pass | Duration (ms) |",
        "| -------------- | --------- | --------- | ---- | ------------- |",
        "| a\\\\\\|b         | 0         | 0         | true | 1             |",
        "| echo a\\|b      | 0         | 0         | true | 1             |",
        "| line1<br>line2 | 0         | 0         | true | 1             |",
      ].join("\n"),
    );
  });

  it("escapes HTML brackets in command names", () => {
    const table = buildEvidenceTable([row("<script>alert(1)</script>", 0, 1, 1)]);
    expect(table).toContain(
      "| &lt;script&gt;alert(1)&lt;/script&gt; | 0         | 1         | false | 1             |",
    );
  });

  it("has no trailing newline and a constant column count on every table line", () => {
    // Each line has the same number of raw `|` separators: brackets in a
    // command are HTML-escaped and never add one.
    const table = buildEvidenceTable([row("<x>", 0, 0, 1), row("z", 0, 0, 2)]);
    expect(table.endsWith("\n")).toBe(false);
    for (const line of table.split("\n")) {
      expect(line.split("|")).toHaveLength(7);
    }
    const escaped = buildEvidenceTable([row("x|y", 0, 0, 1)]);
    expect(escaped.split("\n")[2]).toMatch(/^\| x\\\|y *\| 0 +\| 0 +\| true \| 1 +\|$/);
  });

  it("is deterministic across repeated calls and does not mutate the input rows", () => {
    const rows = PASSING;
    const snapshot = rows.map((r) => ({ ...r }));
    const first = buildEvidenceTable(rows);
    expect(buildEvidenceTable(rows)).toBe(first);
    expect(rows).toEqual(snapshot);
    expect(rows.map((r) => r.command)).toEqual([
      "npx vitest run tests/smoke.test.ts",
      "npm run typecheck",
    ]);
  });

  it("renders a single row", () => {
    expect(buildEvidenceTable([row("npm test", 0, 0, 0)])).toBe(
      [
        "| Command  | Base exit | Head exit | Pass | Duration (ms) |",
        "| -------- | --------- | --------- | ---- | ------------- |",
        "| npm test | 0         | 0         | true | 0             |",
      ].join("\n"),
    );
  });

  it("renders a command exactly as wide as the column header without padding", () => {
    expect(buildEvidenceTable([row("Command", 0, 0, 1)])).toBe(
      [
        "| Command | Base exit | Head exit | Pass | Duration (ms) |",
        "| ------- | --------- | --------- | ---- | ------------- |",
        "| Command | 0         | 0         | true | 1             |",
      ].join("\n"),
    );
  });

  it("accepts row-like objects created outside the constructor", () => {
    const plain = { command: "npm test", baseExit: 0, headExit: 0, durationMs: 3 };
    expect(buildEvidenceTable([plain as EvidenceRow])).toBe(buildEvidenceTable([row("npm test", 0, 0, 3)]));
  });

  it("rejects input that is not an array", () => {
    expect(() => buildEvidenceTable(undefined as unknown as EvidenceRow[])).toThrow(TypeError);
    expect(() => buildEvidenceTable(null as unknown as EvidenceRow[])).toThrow(TypeError);
    expect(() => buildEvidenceTable({ length: 0 } as unknown as EvidenceRow[])).toThrow(TypeError);
  });

  it("rejects entries that are not objects", () => {
    expect(() => buildEvidenceTable([null as unknown as EvidenceRow])).toThrow(TypeError);
    expect(() => buildEvidenceTable([undefined as unknown as EvidenceRow])).toThrow(TypeError);
    expect(() => buildEvidenceTable(["npm test" as unknown as EvidenceRow])).toThrow(TypeError);
    expect(() => buildEvidenceTable([row("ok", 0, 0, 1), 7 as unknown as EvidenceRow])).toThrow(
      /rows\[1\] must be an EvidenceRow object, got number/,
    );
  });

  it("re-validates row-like objects and reports the offending index", () => {
    const good = row("ok", 0, 0, 1);
    expect(() =>
      buildEvidenceTable([good, { command: "  ", baseExit: 0, headExit: 0, durationMs: 1 } as EvidenceRow]),
    ).toThrow(/rows\[1\]: command must be a non-empty string/);
    expect(() =>
      buildEvidenceTable([good, { command: "x", baseExit: 0.5, headExit: 0, durationMs: 1 } as EvidenceRow]),
    ).toThrow(/rows\[1\]: baseExit must be an integer exit code/);
    expect(() =>
      buildEvidenceTable([good, { command: "x", baseExit: 0, headExit: Number.NaN, durationMs: 1 } as EvidenceRow]),
    ).toThrow(/rows\[1\]: headExit must be an integer exit code/);
    expect(() =>
      buildEvidenceTable([good, { command: "x", baseExit: 0, headExit: 0, durationMs: -1 } as EvidenceRow]),
    ).toThrow(RangeError);
    expect(() =>
      buildEvidenceTable([good, { command: 5, baseExit: 0, headExit: 0, durationMs: 1 } as unknown as EvidenceRow]),
    ).toThrow(TypeError);
  });

  it("reports row-level validation errors with the row index", () => {
    expect(() => buildEvidenceTable([row("ok", 0, 0, 1), null as unknown as EvidenceRow])).toThrow(
      /rows\[1\] must be an EvidenceRow object, got null/,
    );
  });
});
