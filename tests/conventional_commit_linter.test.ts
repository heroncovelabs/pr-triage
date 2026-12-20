import { describe, expect, it } from "vitest";
import {
  type CommitLintFinding,
  type CommitLintOptions,
  DEFAULT_MAX_HEADER_LENGTH,
  lintConventionalCommits,
} from "../src/conventional_commit_linter.js";

function rulesOf(message: string, options?: CommitLintOptions): string[] {
  return lintConventionalCommits([message], options).map((finding) => finding.rule);
}

describe("lintConventionalCommits", () => {
  it("accepts well-formed commits with scopes, bangs, bodies, and footers", () => {
    const findings = lintConventionalCommits([
      "feat: add retry budget",
      "fix(parser): handle empty logs",
      "refactor(api)!: drop legacy endpoint",
      "docs(readme): explain flags\n\nLonger explanation here.\n\nRefs: #12",
      "feat!: switch config format\n\nBREAKING CHANGE: config.yml is now config.json",
      "perf(core): faster sort\n\nBREAKING-CHANGE: sort is no longer stable",
    ]);
    expect(findings).toEqual([]);
  });

  it("returns no findings for an empty input list", () => {
    expect(lintConventionalCommits([])).toEqual([]);
  });

  it("reports empty messages and headers", () => {
    expect(rulesOf("")).toEqual(["header-empty"]);
    expect(rulesOf("   \n\nbody only")).toEqual(["header-empty"]);
  });

  it("reports headers that do not follow the grammar", () => {
    expect(rulesOf("add retry budget")).toEqual(["header-format"]);
    expect(rulesOf("feat:missing space")).toEqual(["header-format"]);
    expect(rulesOf("feat (core): space before scope")).toEqual(["header-format"]);
    expect(rulesOf("feat(core: unclosed scope")).toEqual(["header-format"]);
  });

  it("reports type case and unknown types", () => {
    expect(rulesOf("Feat: add thing")).toEqual(["type-case"]);
    expect(rulesOf("feature: add thing")).toEqual(["type-enum"]);
    expect(rulesOf("FEATURE: add thing")).toEqual(["type-case", "type-enum"]);
  });

  it("honours a custom type list", () => {
    expect(rulesOf("feature: add thing", { types: ["feature"] })).toEqual([]);
    expect(rulesOf("feat: add thing", { types: ["feature"] })).toEqual(["type-enum"]);
  });

  it("reports empty, malformed, and disallowed scopes", () => {
    expect(rulesOf("fix(): typo")).toEqual(["scope-empty"]);
    expect(rulesOf("fix( ): typo")).toEqual(["scope-empty"]);
    expect(rulesOf("fix(Core): typo")).toEqual(["scope-format"]);
    expect(rulesOf("fix(my scope): typo")).toEqual(["scope-format"]);
    expect(rulesOf("fix(api/v2): typo")).toEqual([]);
    expect(rulesOf("fix(web): typo", { scopes: ["api", "cli"] })).toEqual(["scope-enum"]);
    expect(rulesOf("fix(api): typo", { scopes: ["api", "cli"] })).toEqual([]);
  });

  it("requires a scope only when configured", () => {
    expect(rulesOf("fix: typo")).toEqual([]);
    expect(rulesOf("fix: typo", { requireScope: true })).toEqual(["scope-required"]);
    expect(rulesOf("fix(api): typo", { requireScope: true })).toEqual([]);
  });

  it("reports empty descriptions and trailing full stops", () => {
    expect(rulesOf("feat:")).toEqual(["subject-empty"]);
    expect(rulesOf("feat(api):   ")).toEqual(["subject-empty"]);
    expect(rulesOf("feat: add thing.")).toEqual(["subject-full-stop"]);
  });

  it("warns on headers longer than the limit", () => {
    const long = `feat: ${"x".repeat(DEFAULT_MAX_HEADER_LENGTH)}`;
    const [finding] = lintConventionalCommits([long]);
    expect(finding.rule).toBe("header-max-length");
    expect(finding.severity).toBe("warning");
    expect(rulesOf("feat: abcdef", { maxHeaderLength: 10 })).toEqual(["header-max-length"]);
    expect(rulesOf("feat: abcd", { maxHeaderLength: 10 })).toEqual([]);
  });

  it("requires a blank line between header and body", () => {
    const findings = lintConventionalCommits(["fix: typo\nbody starts too early"]);
    expect(findings).toEqual([
      {
        index: 0,
        line: 2,
        rule: "body-leading-blank",
        severity: "error",
        message: "Body must be separated from the header by a blank line.",
      },
    ]);
  });

  it("reports malformed breaking-change footers with their line numbers", () => {
    const findings = lintConventionalCommits([
      "feat!: x\n\nBreaking change: lower case",
      "feat!: x\n\nBREAKING CHANGES: plural",
      "feat!: x\n\nBREAKING CHANGE missing colon",
      "feat!: x\n\nbody\n\nBREAKING CHANGE:",
    ]);
    expect(findings.map((finding) => [finding.index, finding.line, finding.rule])).toEqual([
      [0, 3, "breaking-change-format"],
      [1, 3, "breaking-change-format"],
      [2, 3, "breaking-change-format"],
      [3, 5, "breaking-change-description"],
    ]);
  });

  it("does not mistake breaking-change prose for a footer", () => {
    expect(rulesOf("feat: x\n\nBreaking changes are listed in the changelog.")).toEqual([]);
  });

  it("normalizes CRLF line endings and ignores git comment lines", () => {
    expect(rulesOf("fix: typo\r\n\r\nBody text\r\n")).toEqual([]);
    expect(rulesOf("fix: typo\n# Please enter the commit message\n")).toEqual([]);
  });

  it("skips git-generated merge and revert messages unless disabled", () => {
    const merge = "Merge pull request #7 from org/branch";
    const revert = 'Revert "feat: add thing"';
    expect(lintConventionalCommits([merge, revert])).toEqual([]);
    expect(lintConventionalCommits([merge, revert], { ignoreGenerated: false }).map((f) => f.rule)).toEqual([
      "header-format",
      "header-format",
    ]);
  });

  it("sorts findings by message index, line, then rule", () => {
    const findings = lintConventionalCommits(["ok: fine", "Feature(Bad): done.\nBreaking change: yes", "fix: ok"]);
    const keys = findings.map((finding: CommitLintFinding) => `${finding.index}:${finding.line}:${finding.rule}`);
    expect(keys).toEqual([
      "0:1:type-enum",
      "1:1:scope-format",
      "1:1:subject-full-stop",
      "1:1:type-case",
      "1:1:type-enum",
      "1:2:body-leading-blank",
      "1:2:breaking-change-format",
    ]);
  });

  it("is deterministic across repeated calls", () => {
    const messages = ["Feat(x y): a.", "fix: b\nnope", "chore(): "];
    expect(lintConventionalCommits(messages)).toEqual(lintConventionalCommits(messages));
  });
});
