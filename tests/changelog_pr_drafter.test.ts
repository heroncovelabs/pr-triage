import { describe, expect, it } from "vitest";
import {
  draftChangelogFromPrs,
  stripInternalTags,
  type MergedPr,
} from "../src/changelog_pr_drafter.js";

describe("stripInternalTags", () => {
  it("removes bracket tags, HTML comments and trailing PR refs", () => {
    expect(stripInternalTags("[WIP] [PROJ-42] Add export button <!-- todo --> (#12)")).toBe(
      "Add export button",
    );
    expect(stripInternalTags("Fix crash [skip ci] (#3) (#4)")).toBe("Fix crash");
  });

  it("keeps markdown links and inner PR refs", () => {
    expect(stripInternalTags("See [docs](https://example.test) (#5) for details")).toBe(
      "See [docs](https://example.test) (#5) for details",
    );
  });
});

describe("draftChangelogFromPrs", () => {
  it("groups PRs into Keep-a-Changelog sections in a fixed order", () => {
    const prs: MergedPr[] = [
      { number: 4, title: "fix(parser): handle empty logs" },
      { number: 1, title: "feat: add SARIF export" },
      { number: 2, title: "Rework summary layout" },
      { number: 3, title: "Patch token leak in logs", labels: ["security"] },
      { number: 5, title: "feat!: drop Node 16 support" },
    ];
    expect(draftChangelogFromPrs(prs, { version: "1.2.0", date: "2026-12-19" })).toBe(
      [
        "## [1.2.0] - 2026-12-19",
        "",
        "### Added",
        "",
        "- Add SARIF export (#1)",
        "",
        "### Changed",
        "",
        "- Rework summary layout (#2)",
        "",
        "### Fixed",
        "",
        "- Handle empty logs (#4)",
        "",
        "### Security",
        "",
        "- Patch token leak in logs (#3)",
        "",
        "### Breaking",
        "",
        "- Drop Node 16 support (#5)",
        "",
      ].join("\n"),
    );
  });

  it("defaults the heading to Unreleased and reports empty input", () => {
    expect(draftChangelogFromPrs([])).toBe("## [Unreleased]\n\nNo notable changes.\n");
    expect(draftChangelogFromPrs([], { version: "  ", date: "" })).toBe(
      "## [Unreleased]\n\nNo notable changes.\n",
    );
  });

  it("prefers labels over the conventional type and normalizes label spelling", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "feat: retry flaky uploads", labels: ["Type: Bug"] },
      { number: 2, title: "Remove legacy flag", labels: ["kind/Breaking Change", "enhancement"] },
      { number: 3, title: "Add dark mode", labels: ["Enhancement"] },
    ]);
    expect(out).toContain("### Added\n\n- Add dark mode (#3)\n");
    expect(out).toContain("### Fixed\n\n- Retry flaky uploads (#1)\n");
    expect(out).toContain("### Breaking\n\n- Remove legacy flag (#2)\n");
  });

  it("skips PRs labelled internal or skip-changelog, including their commits", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "feat: secret dashboard", labels: ["internal"], commits: ["feat: widget"] },
      { number: 2, title: "Bump CI image", labels: ["skip_changelog"] },
      { number: 3, title: "Add CSV export" },
    ]);
    expect(out).toBe("## [Unreleased]\n\n### Changed\n\n- Add CSV export (#3)\n");
  });

  it("omits non-user-facing conventional types like chore, ci and docs", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "chore: bump deps" },
      { number: 2, title: "docs(readme): typo" },
      { number: 3, title: "ci: cache node_modules" },
    ]);
    expect(out).toBe("## [Unreleased]\n\nNo notable changes.\n");
  });

  it("lets labels surface otherwise ignored types", () => {
    const out = draftChangelogFromPrs([
      { number: 7, title: "chore(deps): bump undici for CVE fix", labels: ["security"] },
    ]);
    expect(out).toContain("### Security\n\n- Bump undici for CVE fix (#7)\n");
  });

  it("treats unknown conventional-looking prefixes as plain text", () => {
    const out = draftChangelogFromPrs([{ number: 1, title: "UI: tweak spacing" }]);
    expect(out).toContain("### Changed\n\n- UI: tweak spacing (#1)\n");
  });

  it("adds entries from conventional commit summaries and skips the rest", () => {
    const out = draftChangelogFromPrs([
      {
        number: 10,
        title: "Parser improvements",
        commits: [
          "fix: ignore BOM in junit files",
          "feat(cli): add --json flag",
          "wip",
          "Merge branch 'main' into parser",
          "test: more fixtures",
          "refactor!: rename parse() to parseLog()",
        ],
      },
    ]);
    expect(out).toBe(
      [
        "## [Unreleased]",
        "",
        "### Added",
        "",
        "- Add --json flag (#10)",
        "",
        "### Changed",
        "",
        "- Parser improvements (#10)",
        "",
        "### Fixed",
        "",
        "- Ignore BOM in junit files (#10)",
        "",
        "### Breaking",
        "",
        "- Rename parse() to parseLog() (#10)",
        "",
      ].join("\n"),
    );
  });

  it("only uses the first line of multi-line commit messages", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "chore: sync", commits: ["fix: handle null line\n\nLong explanation here"] },
    ]);
    expect(out).toBe("## [Unreleased]\n\n### Fixed\n\n- Handle null line (#1)\n");
  });

  it("extracts BREAKING CHANGE footers from PR bodies", () => {
    const out = draftChangelogFromPrs([
      {
        number: 8,
        title: "feat: new config loader",
        body: "Summary\n\nBREAKING CHANGE: `triage.json` is no longer read [JIRA-9]\nBREAKING-CHANGE: CLI exits 2 on parse errors",
      },
    ]);
    expect(out).toContain("### Added\n\n- New config loader (#8)\n");
    expect(out).toContain(
      "### Breaking\n\n- CLI exits 2 on parse errors (#8)\n- `triage.json` is no longer read (#8)\n",
    );
  });

  it("deduplicates entries across PRs and commits, merging PR refs", () => {
    const out = draftChangelogFromPrs([
      { number: 12, title: "fix: Handle empty logs.", commits: ["fix: handle empty logs"] },
      { number: 3, title: "[backport] fix: handle  empty logs (#3)" },
    ]);
    expect(out).toBe("## [Unreleased]\n\n### Fixed\n\n- Handle empty logs (#3, #12)\n");
  });

  it("keeps the highest-precedence section for duplicated entries", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "Upgrade parser" },
      { number: 2, title: "upgrade parser", labels: ["security"] },
    ]);
    expect(out).toBe("## [Unreleased]\n\n### Security\n\n- Upgrade parser (#1, #2)\n");
  });

  it("drops entries that are empty after stripping tags", () => {
    const out = draftChangelogFromPrs([
      { number: 1, title: "[WIP] (#1)" },
      { number: 2, title: "feat: " },
    ]);
    expect(out).toBe("## [Unreleased]\n\nNo notable changes.\n");
  });

  it("is deterministic regardless of input order and does not mutate input", () => {
    const prs: MergedPr[] = [
      { number: 3, title: "feat: zeta feature", labels: ["feature"] },
      { number: 1, title: "feat: alpha feature", commits: ["fix: beta bug"] },
      { number: 2, title: "fix: Beta bug" },
      { number: 4, title: "Gamma tweak" },
    ];
    const snapshot = JSON.stringify(prs);
    const forward = draftChangelogFromPrs(prs);
    const reversed = draftChangelogFromPrs([...prs].reverse());
    expect(reversed).toBe(forward);
    expect(JSON.stringify(prs)).toBe(snapshot);
    expect(forward).toBe(
      [
        "## [Unreleased]",
        "",
        "### Added",
        "",
        "- Alpha feature (#1)",
        "- Zeta feature (#3)",
        "",
        "### Changed",
        "",
        "- Gamma tweak (#4)",
        "",
        "### Fixed",
        "",
        "- Beta bug (#1, #2)",
        "",
      ].join("\n"),
    );
  });
});
