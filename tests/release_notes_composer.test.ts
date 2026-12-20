import { describe, expect, it } from "vitest";
import {
  composeReleaseNotes,
  type CommitRecord,
  type ReleaseNotesModel,
} from "../src/release_notes_composer.js";

const SECTION_ORDER = ["breaking", "feature", "fix", "perf", "docs", "chore", "other"];

function entriesOf(model: ReleaseNotesModel, kind: string): string[] {
  return model.sections.find((section) => section.kind === kind)?.entries.map((e) => e.subject) ?? [];
}

const COMMITS: CommitRecord[] = [
  { sha: "a1b2c3d4e5f6", kind: "fix", subject: "Handle empty logs", scope: "parser" },
  { sha: "b2c3d4e5f6a7", kind: "feat", subject: "Add export button", scope: "ui" },
  { sha: "c3d4e5f6a7b8", kind: "feat", subject: "Drop legacy config", breaking: true },
  { sha: "d4e5f6a7b8c9", kind: "docs", subject: "Document retries" },
  { sha: "e5f6a7b8c9d0", kind: "perf", subject: "Cache lookups" },
  { sha: "f6a7b8c9d0e1", kind: "ci", subject: "Bump runner image" },
  { sha: "0a1b2c3d4e5f", kind: "experiment", subject: "Try new layout" },
];

describe("composeReleaseNotes", () => {
  it("groups commits by change kind into a fixed section order", () => {
    const model = composeReleaseNotes(COMMITS);
    expect(model.sections.map((s) => s.kind)).toEqual(SECTION_ORDER);
    expect(model.sections.map((s) => s.title)).toEqual([
      "Breaking Changes",
      "Features",
      "Bug Fixes",
      "Performance",
      "Documentation",
      "Maintenance",
      "Other Changes",
    ]);
    expect(entriesOf(model, "breaking")).toEqual(["Drop legacy config"]);
    expect(entriesOf(model, "feature")).toEqual(["Add export button"]);
    expect(entriesOf(model, "fix")).toEqual(["Handle empty logs"]);
    expect(entriesOf(model, "perf")).toEqual(["Cache lookups"]);
    expect(entriesOf(model, "docs")).toEqual(["Document retries"]);
    expect(entriesOf(model, "chore")).toEqual(["Bump runner image"]);
    expect(entriesOf(model, "other")).toEqual(["Try new layout"]);
    expect(model.totalEntries).toBe(7);
  });

  it("renders a stable markdown document", () => {
    const model = composeReleaseNotes(COMMITS);
    expect(model.markdown).toBe(
      [
        "# Release Notes",
        "",
        "## Breaking Changes",
        "",
        "- Drop legacy config (c3d4e5f)",
        "",
        "## Features",
        "",
        "- **ui:** Add export button (b2c3d4e)",
        "",
        "## Bug Fixes",
        "",
        "- **parser:** Handle empty logs (a1b2c3d)",
        "",
        "## Performance",
        "",
        "- Cache lookups (e5f6a7b)",
        "",
        "## Documentation",
        "",
        "- Document retries (d4e5f6a)",
        "",
        "## Maintenance",
        "",
        "- Bump runner image (f6a7b8c)",
        "",
        "## Other Changes",
        "",
        "- Try new layout (0a1b2c3)",
        "",
      ].join("\n"),
    );
  });

  it("produces identical output regardless of input order", () => {
    const forward = composeReleaseNotes(COMMITS);
    const reversed = composeReleaseNotes([...COMMITS].reverse());
    expect(reversed).toEqual(forward);
  });

  it("returns the full skeleton with placeholders when there are no commits", () => {
    const model = composeReleaseNotes([]);
    expect(model.totalEntries).toBe(0);
    expect(model.sections.map((s) => s.kind)).toEqual(SECTION_ORDER);
    expect(model.sections.every((s) => s.entries.length === 0)).toBe(true);
    expect(model.markdown.startsWith("# Release Notes\n\n## Breaking Changes\n\n_No changes._\n")).toBe(
      true,
    );
    expect(model.markdown.match(/_No changes\._/g)).toHaveLength(7);
    expect(model.markdown.endsWith("## Other Changes\n\n_No changes._\n")).toBe(true);
  });

  it("matches kinds case-insensitively and maps aliases", () => {
    const model = composeReleaseNotes([
      { sha: "1111111aaa", kind: " FEAT ", subject: "Upper-case feat" },
      { sha: "2222222bbb", kind: "Bugfix", subject: "Alias bugfix" },
      { sha: "3333333ccc", kind: "refactor", subject: "Alias refactor" },
      { sha: "4444444ddd", kind: "performance", subject: "Alias performance" },
      { sha: "5555555eee", kind: "", subject: "Empty kind" },
    ]);
    expect(entriesOf(model, "feature")).toEqual(["Upper-case feat"]);
    expect(entriesOf(model, "fix")).toEqual(["Alias bugfix"]);
    expect(entriesOf(model, "chore")).toEqual(["Alias refactor"]);
    expect(entriesOf(model, "perf")).toEqual(["Alias performance"]);
    expect(entriesOf(model, "other")).toEqual(["Empty kind"]);
  });

  it("routes breaking commits to the breaking section whatever their kind", () => {
    const model = composeReleaseNotes([
      { sha: "aaaaaaa111", kind: "fix", subject: "Change error codes", breaking: true },
      { sha: "bbbbbbb222", kind: "breaking", subject: "Remove v1 API" },
      { sha: "ccccccc333", kind: "fix", subject: "Plain fix", breaking: false },
    ]);
    expect(entriesOf(model, "breaking")).toEqual(["Change error codes", "Remove v1 API"]);
    expect(entriesOf(model, "fix")).toEqual(["Plain fix"]);
  });

  it("sorts entries by scope, then subject, then sha", () => {
    const model = composeReleaseNotes([
      { sha: "fffffff000", kind: "fix", subject: "Same subject", scope: "b" },
      { sha: "eeeeeee000", kind: "fix", subject: "Same subject", scope: "b" },
      { sha: "ddddddd000", kind: "fix", subject: "Alpha", scope: "b" },
      { sha: "ccccccc000", kind: "fix", subject: "Zulu", scope: "a" },
      { sha: "bbbbbbb000", kind: "fix", subject: "Unscoped" },
    ]);
    const fixes = model.sections.find((s) => s.kind === "fix")?.entries ?? [];
    expect(fixes.map((e) => [e.scope, e.subject, e.shortSha])).toEqual([
      [undefined, "Unscoped", "bbbbbbb"],
      ["a", "Zulu", "ccccccc"],
      ["b", "Alpha", "ddddddd"],
      ["b", "Same subject", "eeeeeee"],
      ["b", "Same subject", "fffffff"],
    ]);
  });

  it("normalizes subjects, scopes and shas", () => {
    const model = composeReleaseNotes([
      {
        sha: "  ABCDEF1234  ",
        kind: "feat",
        subject: "  Add   multi\tspace  subject \nbody text that is ignored",
        scope: "   ",
      },
    ]);
    const [entry] = model.sections.find((s) => s.kind === "feature")?.entries ?? [];
    expect(entry).toEqual({ sha: "abcdef1234", shortSha: "abcdef1", subject: "Add multi space subject" });
    expect(model.markdown).toContain("- Add multi space subject (abcdef1)\n");
  });

  it("keeps short shas intact", () => {
    const model = composeReleaseNotes([{ sha: "abc", kind: "fix", subject: "Tiny sha" }]);
    expect(model.markdown).toContain("- Tiny sha (abc)\n");
  });

  it("skips commits with blank subjects or shas", () => {
    const model = composeReleaseNotes([
      { sha: "1234567890", kind: "fix", subject: "   " },
      { sha: "   ", kind: "fix", subject: "No sha" },
      { sha: "2345678901", kind: "fix", subject: "\nOnly body" },
      { sha: "3456789012", kind: "fix", subject: "Kept" },
    ]);
    expect(entriesOf(model, "fix")).toEqual(["Kept"]);
    expect(model.totalEntries).toBe(1);
  });

  it("collapses duplicate shas deterministically, preferring the earliest section", () => {
    const duplicates: CommitRecord[] = [
      { sha: "9999999aaa", kind: "fix", subject: "Fix as fix" },
      { sha: "9999999AAA", kind: "feat", subject: "Fix as feature" },
      { sha: "8888888bbb", kind: "docs", subject: "Zeta wording" },
      { sha: "8888888bbb", kind: "docs", subject: "Alpha wording" },
    ];
    const model = composeReleaseNotes(duplicates);
    expect(entriesOf(model, "feature")).toEqual(["Fix as feature"]);
    expect(entriesOf(model, "fix")).toEqual([]);
    expect(entriesOf(model, "docs")).toEqual(["Alpha wording"]);
    expect(model.totalEntries).toBe(2);
    expect(composeReleaseNotes([...duplicates].reverse())).toEqual(model);
  });

  it("does not mutate the input commits", () => {
    const input: CommitRecord[] = [
      { sha: "B000000000", kind: "fix", subject: " b " },
      { sha: "A000000000", kind: "fix", subject: " a " },
    ];
    const snapshot = structuredClone(input);
    composeReleaseNotes(input);
    expect(input).toEqual(snapshot);
  });
});
