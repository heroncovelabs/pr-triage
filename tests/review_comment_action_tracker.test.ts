import { describe, expect, it } from "vitest";
import {
  extractActionItems,
  type ReviewComment,
} from "../src/review_comment_action_tracker.js";

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return { id: "c1", path: "src/a.ts", body: "TODO: fix", resolved: false, ...overrides };
}

describe("extractActionItems", () => {
  it("returns an empty list for empty input", () => {
    expect(extractActionItems([])).toEqual([]);
  });

  it("detects each of the ACTION, TODO and MUST markers", () => {
    const items = extractActionItems([
      comment({ id: "a", body: "ACTION: rename this" }),
      comment({ id: "b", body: "TODO add a test" }),
      comment({ id: "c", body: "You MUST handle null" }),
    ]);
    expect(items.map((item) => item.line)).toEqual([
      "ACTION: rename this",
      "TODO add a test",
      "You MUST handle null",
    ]);
  });

  it("ignores comments without markers, lowercase markers and embedded words", () => {
    const items = extractActionItems([
      comment({ id: "a", body: "Looks good to me" }),
      comment({ id: "b", body: "todo: maybe later\nyou must not" }),
      comment({ id: "c", body: "TODOS and MUSTARD and TRANSACTIONS" }),
      comment({ id: "d", body: "" }),
    ]);
    expect(items).toEqual([]);
  });

  it("keeps the first marker line, trimmed, across LF and CRLF bodies", () => {
    const items = extractActionItems([
      comment({ id: "a", body: "Nice work.\n   MUST validate input  \nTODO: later" }),
      comment({ id: "b", body: "Intro\r\n\tACTION: split function\t\r\nMore" }),
    ]);
    expect(items.map((item) => item.line)).toEqual([
      "MUST validate input",
      "ACTION: split function",
    ]);
  });

  it("derives status from the resolved flag and carries id, path and resolved", () => {
    const items = extractActionItems([
      comment({ id: "open", path: "src/x.ts", resolved: false }),
      comment({ id: "done", path: "src/y.ts", resolved: true }),
    ]);
    expect(items).toEqual([
      { id: "open", path: "src/x.ts", line: "TODO: fix", resolved: false, status: "open" },
      { id: "done", path: "src/y.ts", line: "TODO: fix", resolved: true, status: "closed" },
    ]);
  });

  it("sorts open items first, then by ascending path and id", () => {
    const items = extractActionItems([
      comment({ id: "5", path: "src/a.ts", resolved: true }),
      comment({ id: "4", path: "src/b.ts", resolved: false }),
      comment({ id: "3", path: "src/a.ts", resolved: false }),
      comment({ id: "1", path: "src/a.ts", resolved: false }),
      comment({ id: "2", path: "src/0.ts", resolved: true }),
    ]);
    expect(items.map((item) => [item.status, item.path, item.id])).toEqual([
      ["open", "src/a.ts", "1"],
      ["open", "src/a.ts", "3"],
      ["open", "src/b.ts", "4"],
      ["closed", "src/0.ts", "2"],
      ["closed", "src/a.ts", "5"],
    ]);
  });

  it("does not mutate its input", () => {
    const input = [comment({ id: "b" }), comment({ id: "a" })];
    const snapshot = structuredClone(input);
    extractActionItems(input);
    expect(input).toEqual(snapshot);
  });

  it("rejects invalid comments with a TypeError", () => {
    const invalid = (overrides: Record<string, unknown>) =>
      [{ ...comment(), ...overrides }] as unknown as ReviewComment[];
    expect(() => extractActionItems(invalid({ id: "" }))).toThrow(TypeError);
    expect(() => extractActionItems(invalid({ path: 1 }))).toThrow(/path must be a string/);
    expect(() => extractActionItems(invalid({ body: null }))).toThrow(/body must be a string/);
    expect(() => extractActionItems(invalid({ resolved: "yes" }))).toThrow(
      /resolved must be a boolean/,
    );
  });
});
