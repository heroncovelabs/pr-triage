import { describe, expect, it } from "vitest";
import { escapeMarkdownCell, renderMarkdownTable } from "../src/markdown_table.js";
import type { MarkdownTableAlignment } from "../src/markdown_table.js";

describe("escapeMarkdownCell", () => {
  it("leaves plain text unchanged", () => {
    expect(escapeMarkdownCell("tests/a.test.ts:12")).toBe("tests/a.test.ts:12");
    expect(escapeMarkdownCell("")).toBe("");
  });

  it("stringifies primitives and maps null and undefined to an empty cell", () => {
    expect(escapeMarkdownCell(42)).toBe("42");
    expect(escapeMarkdownCell(-1.5)).toBe("-1.5");
    expect(escapeMarkdownCell(true)).toBe("true");
    expect(escapeMarkdownCell(10n)).toBe("10");
    expect(escapeMarkdownCell(null)).toBe("");
    expect(escapeMarkdownCell(undefined)).toBe("");
  });

  it("escapes pipes", () => {
    expect(escapeMarkdownCell("a|b||c")).toBe("a\\|b\\|\\|c");
  });

  it("escapes backslashes before pipes so an escaped pipe cannot be un-escaped", () => {
    expect(escapeMarkdownCell("\\")).toBe("\\\\");
    expect(escapeMarkdownCell("a\\|b")).toBe("a\\\\\\|b");
  });

  it("turns every line break style into <br>", () => {
    expect(escapeMarkdownCell("a\nb\r\nc\rd")).toBe("a<br>b<br>c<br>d");
    expect(escapeMarkdownCell("\n\n")).toBe("<br><br>");
  });

  it("encodes HTML brackets and ampersands as entities", () => {
    expect(escapeMarkdownCell("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(escapeMarkdownCell("a & b")).toBe("a &amp; b");
    expect(escapeMarkdownCell("&lt;")).toBe("&amp;lt;");
  });

  it("keeps the inserted <br> intact when combined with brackets", () => {
    expect(escapeMarkdownCell("<a>\n|")).toBe("&lt;a&gt;<br>\\|");
  });

  it("escapes every metacharacter in a mixed input", () => {
    expect(escapeMarkdownCell("x|y\n<z>&\\")).toBe("x\\|y<br>&lt;z&gt;&amp;\\\\");
  });
});

describe("renderMarkdownTable", () => {
  it("renders a padded table with default alignment", () => {
    expect(
      renderMarkdownTable(
        ["Name", "Count"],
        [
          ["alpha", 1],
          ["be", 12345],
        ],
      ),
    ).toBe(
      [
        "| Name  | Count |",
        "| ----- | ----- |",
        "| alpha | 1     |",
        "| be    | 12345 |",
      ].join("\n"),
    );
  });

  it("renders a header-only table when there are no rows", () => {
    expect(renderMarkdownTable(["File"], [])).toBe(["| File |", "| ---- |"].join("\n"));
  });

  it("enforces a minimum column width of three", () => {
    expect(renderMarkdownTable(["a", ""], [["", "b"]], ["center", "none"])).toBe(
      ["|  a  |     |", "| :-: | --- |", "|     | b   |"].join("\n"),
    );
  });

  it("applies left, center, right and none alignments", () => {
    const alignments: MarkdownTableAlignment[] = ["left", "center", "right", "none"];
    expect(renderMarkdownTable(["L", "C", "R", "N"], [["xxxx", "yyyy", "zzzz", "wwww"], ["a", "b", "c", "d"]], alignments)).toBe(
      [
        "| L    |  C   |    R | N    |",
        "| :--- | :--: | ---: | ---- |",
        "| xxxx | yyyy | zzzz | wwww |",
        "| a    |  b   |    c | d    |",
      ].join("\n"),
    );
  });

  it("puts the extra space on the right when centering an odd gap", () => {
    expect(renderMarkdownTable(["Head"], [["ab"], ["a"]], ["center"])).toBe(
      ["| Head |", "| :--: |", "|  ab  |", "|  a   |"].join("\n"),
    );
  });

  it("defaults missing alignments to none", () => {
    expect(renderMarkdownTable(["a", "b"], [], ["right"])).toBe(["|   a | b   |", "| --: | --- |"].join("\n"));
  });

  it("escapes headers and cells and sizes columns by the escaped text", () => {
    expect(renderMarkdownTable(["a|b"], [["<x>"], ["1\n2"]])).toBe(
      ["| a\\|b      |", "| --------- |", "| &lt;x&gt; |", "| 1<br>2    |"].join("\n"),
    );
  });

  it("pads short rows with empty cells and renders null values as empty", () => {
    expect(renderMarkdownTable(["a", "b", "c"], [["1"], [null, undefined, 3]])).toBe(
      ["| a   | b   | c   |", "| --- | --- | --- |", "| 1   |     |     |", "|     |     | 3   |"].join("\n"),
    );
  });

  it("measures width in code points so emoji align", () => {
    expect(renderMarkdownTable(["Icon"], [["😀"], ["ok"]])).toBe(
      ["| Icon |", "| ---- |", "| 😀    |", "| ok   |"].join("\n"),
    );
  });

  it("has no trailing newline and a constant column count per line", () => {
    const table = renderMarkdownTable(["a", "b"], [["x|y", "z"]]);
    expect(table.endsWith("\n")).toBe(false);
    for (const line of table.split("\n")) {
      expect(line.replace(/\\\|/g, "").split("|")).toHaveLength(4);
    }
  });

  it("produces identical output on repeated calls and does not mutate the input", () => {
    const headers = ["k", "v"];
    const rows = [["b", "2"], ["a", "1"]];
    const snapshot = structuredClone(rows);
    const first = renderMarkdownTable(headers, rows, ["left", "right"]);
    expect(renderMarkdownTable(headers, rows, ["left", "right"])).toBe(first);
    expect(rows).toEqual(snapshot);
    expect(headers).toEqual(["k", "v"]);
  });

  it("rejects a table without headers", () => {
    expect(() => renderMarkdownTable([], [])).toThrow(RangeError);
  });

  it("rejects rows wider than the header", () => {
    expect(() => renderMarkdownTable(["a"], [["1", "2"]])).toThrow(/row 0 has 2 cells but the table has 1 columns/);
  });

  it("rejects too many or unknown alignments", () => {
    expect(() => renderMarkdownTable(["a"], [], ["left", "right"])).toThrow(RangeError);
    expect(() => renderMarkdownTable(["a"], [], ["middle" as MarkdownTableAlignment])).toThrow(/unknown alignment: middle/);
  });
});
