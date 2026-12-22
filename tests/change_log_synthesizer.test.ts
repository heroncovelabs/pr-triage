import { describe, expect, it } from "vitest";
import {
  stripMentions,
  synthesizeChangeLog,
  type ChangeLogEntry,
} from "../src/change_log_synthesizer.js";

describe("stripMentions", () => {
  it("removes mentions together with attribution words and emptied parentheses", () => {
    expect(stripMentions("Speed up parser (thanks @octo-cat)")).toBe("Speed up parser");
    expect(stripMentions("Add retries by @someone")).toBe("Add retries");
    expect(stripMentions("Tidy logs (cc @reviewer, @org/team)")).toBe("Tidy logs");
    expect(stripMentions("@bot fix flaky upload.")).toBe("fix flaky upload");
  });

  it("keeps email addresses and only uses the first line", () => {
    expect(stripMentions("Notify ops@example.test on failure\nsecond line")).toBe(
      "Notify ops@example.test on failure",
    );
  });

  it("returns an empty string for a mention-only title", () => {
    expect(stripMentions("  @someone  ")).toBe("");
  });
});

describe("synthesizeChangeLog", () => {
  const entries: ChangeLogEntry[] = [
    { number: 12, title: "Fix crash on empty log", category: "fix" },
    { number: 3, title: "Add JSON export (thanks @alice)", category: "Feature", author: "alice" },
    { number: 7, title: "Bump lint config", category: "chore" },
    { number: 5, title: "Patch token leak", category: "security" },
    { number: 9, title: "Add CSV export", category: "feature" },
  ];

  it("groups entries into sections in the default category order", () => {
    expect(synthesizeChangeLog(entries)).toEqual([
      { category: "security", items: [{ number: 5, text: "Patch token leak" }] },
      {
        category: "feature",
        items: [
          { number: 3, text: "Add JSON export" },
          { number: 9, text: "Add CSV export" },
        ],
      },
      { category: "fix", items: [{ number: 12, text: "Fix crash on empty log" }] },
    ]);
  });

  it("is independent of input order", () => {
    expect(synthesizeChangeLog([...entries].reverse())).toEqual(synthesizeChangeLog(entries));
  });

  it("drops internal categories and internally labelled PRs", () => {
    const sections = synthesizeChangeLog([
      { number: 1, title: "Tweak CI cache", category: "CI" },
      { number: 2, title: "Add flaky test", category: "test" },
      { number: 3, title: "Rename helper", category: "feature", labels: ["Skip-Changelog"] },
      { number: 4, title: "Add dark mode", category: "feature", labels: ["ui"] },
    ]);
    expect(sections).toEqual([{ category: "feature", items: [{ number: 4, text: "Add dark mode" }] }]);
  });

  it("drops entries with empty categories or titles that are empty after stripping", () => {
    expect(
      synthesizeChangeLog([
        { number: 1, title: "by @someone", category: "fix" },
        { number: 2, title: "Real change", category: "  " },
      ]),
    ).toEqual([]);
  });

  it("returns no sections for empty input", () => {
    expect(synthesizeChangeLog([])).toEqual([]);
  });

  it("never renders author names", () => {
    const sections = synthesizeChangeLog([
      { number: 1, title: "Add search", category: "feature", author: "octo-cat" },
    ]);
    expect(JSON.stringify(sections)).not.toContain("octo-cat");
  });

  it("places unknown categories after known ones, alphabetically", () => {
    const sections = synthesizeChangeLog([
      { number: 1, title: "Zeta", category: "zebra" },
      { number: 2, title: "Alpha", category: "accessibility" },
      { number: 3, title: "Fix", category: "fix" },
    ]);
    expect(sections.map((section) => section.category)).toEqual(["fix", "accessibility", "zebra"]);
  });

  it("honours custom category order and internal sets", () => {
    const sections = synthesizeChangeLog(
      [
        { number: 1, title: "Fix bug", category: "fix" },
        { number: 2, title: "New thing", category: "feature" },
        { number: 3, title: "Refactor core", category: "refactor" },
        { number: 4, title: "Update CI", category: "ci", labels: ["hidden"] },
        { number: 5, title: "Update CI again", category: "ci" },
      ],
      {
        categoryOrder: ["Fix", "feature"],
        internalCategories: ["refactor"],
        internalLabels: ["hidden"],
      },
    );
    expect(sections).toEqual([
      { category: "fix", items: [{ number: 1, text: "Fix bug" }] },
      { category: "feature", items: [{ number: 2, text: "New thing" }] },
      { category: "ci", items: [{ number: 5, text: "Update CI again" }] },
    ]);
  });

  it("orders duplicate PR numbers by text", () => {
    const sections = synthesizeChangeLog([
      { number: 4, title: "Beta", category: "fix" },
      { number: 4, title: "Alpha", category: "fix" },
    ]);
    expect(sections[0]?.items.map((item) => item.text)).toEqual(["Alpha", "Beta"]);
  });

  it("rejects PR numbers that are not positive integers", () => {
    expect(() => synthesizeChangeLog([{ number: 0, title: "x", category: "fix" }])).toThrow(RangeError);
    expect(() => synthesizeChangeLog([{ number: 1.5, title: "x", category: "fix" }])).toThrow(
      RangeError,
    );
  });
});
