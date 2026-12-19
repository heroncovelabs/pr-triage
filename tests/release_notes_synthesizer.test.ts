import { describe, expect, it } from "vitest";
import {
  cleanTitle,
  synthesizeReleaseNotes,
  type ReleasePr,
} from "../src/release_notes_synthesizer.js";

describe("cleanTitle", () => {
  it("removes bracket tags, HTML comments, trailing PR refs and punctuation", () => {
    expect(cleanTitle("[WIP] [PROJ-42] add export button <!-- todo --> (#12)")).toBe(
      "Add export button",
    );
    expect(cleanTitle("Fix crash. (#3) (#4)")).toBe("Fix crash");
  });

  it("strips @mentions together with attribution words and emptied parentheses", () => {
    expect(cleanTitle("Speed up parser (thanks @octo-cat)")).toBe("Speed up parser");
    expect(cleanTitle("Add retries by @someone")).toBe("Add retries");
    expect(cleanTitle("Tidy logs (cc @reviewer, @org/team)")).toBe("Tidy logs");
  });

  it("keeps markdown links and only uses the first line", () => {
    expect(cleanTitle("See [docs](https://example.test)\nsecond line")).toBe(
      "See [docs](https://example.test)",
    );
  });
});

describe("synthesizeReleaseNotes", () => {
  it("groups PRs into categories in a fixed order", () => {
    const prs: ReleasePr[] = [
      { number: 4, title: "fix(parser): handle empty logs" },
      { number: 1, title: "feat: add SARIF export" },
      { number: 2, title: "refactor: split render module" },
      { number: 3, title: "Patch token leak in logs", labels: ["security"] },
      { number: 5, title: "feat!: drop Node 16 support" },
    ];
    expect(synthesizeReleaseNotes(prs, { version: "v1.2.0", date: "2026-12-19" })).toBe(
      [
        "# Release v1.2.0 (2026-12-19)",
        "",
        "## Highlights",
        "",
        "- Add SARIF export (#1)",
        "",
        "## Breaking Changes",
        "",
        "- Drop Node 16 support (#5)",
        "",
        "## Bug Fixes",
        "",
        "- Handle empty logs (#4)",
        "",
        "## Security",
        "",
        "- Patch token leak in logs (#3)",
        "",
        "## Maintenance",
        "",
        "- Split render module (#2)",
        "",
      ].join("\n"),
    );
  });

  it("defaults the heading to Unreleased and reports empty input", () => {
    expect(synthesizeReleaseNotes([])).toBe("# Release Unreleased\n\nNo user-facing changes.\n");
    expect(synthesizeReleaseNotes([], { version: "  ", date: "" })).toBe(
      "# Release Unreleased\n\nNo user-facing changes.\n",
    );
  });

  it("filters internal chore PRs by conventional type and by label", () => {
    const out = synthesizeReleaseNotes([
      { number: 1, title: "chore: bump lint config" },
      { number: 2, title: "ci: cache node_modules" },
      { number: 3, title: "test(parser): more fixtures" },
      { number: 4, title: "style: prettier" },
      { number: 5, title: "feat: hidden dashboard", labels: ["internal"] },
      { number: 6, title: "Tweak release script", labels: ["Skip Release Notes"] },
      { number: 7, title: "Rename helper", labels: ["type/chore"] },
    ]);
    expect(out).toBe("# Release Unreleased\n\nNo user-facing changes.\n");
  });

  it("lets category labels surface otherwise filtered chore types", () => {
    const out = synthesizeReleaseNotes([
      { number: 7, title: "chore(deps): bump undici for CVE fix", labels: ["security"] },
    ]);
    expect(out).toBe("# Release Unreleased\n\n## Security\n\n- Bump undici for CVE fix (#7)\n");
  });

  it("prefers labels over the conventional type and normalizes label spelling", () => {
    const out = synthesizeReleaseNotes([
      { number: 1, title: "feat: retry flaky uploads", labels: ["Type: Bug"] },
      { number: 2, title: "Remove legacy flag", labels: ["kind/Breaking Change", "enhancement"] },
      { number: 3, title: "Add dark mode", labels: ["Enhancement"] },
      { number: 4, title: "Bump typescript", labels: ["dependencies"] },
    ]);
    expect(out).toBe(
      [
        "# Release Unreleased",
        "",
        "## Highlights",
        "",
        "- Add dark mode (#3)",
        "",
        "## Breaking Changes",
        "",
        "- Remove legacy flag (#2)",
        "",
        "## Bug Fixes",
        "",
        "- Retry flaky uploads (#1)",
        "",
        "## Maintenance",
        "",
        "- Bump typescript (#4)",
        "",
      ].join("\n"),
    );
  });

  it("picks the most important category when several labels apply", () => {
    const out = synthesizeReleaseNotes([
      { number: 1, title: "Harden auth", labels: ["bug", "security", "feature"] },
    ]);
    expect(out).toBe("# Release Unreleased\n\n## Security\n\n- Harden auth (#1)\n");
  });

  it("detects BREAKING CHANGE footers in the PR body without rendering the body", () => {
    const out = synthesizeReleaseNotes([
      {
        number: 8,
        title: "feat: new config loader",
        body: "Summary\n\nBREAKING CHANGE: triage.json is no longer read",
      },
    ]);
    expect(out).toBe("# Release Unreleased\n\n## Breaking Changes\n\n- New config loader (#8)\n");
  });

  it("files unprefixed or unknown-prefix titles under Maintenance", () => {
    const out = synthesizeReleaseNotes([
      { number: 2, title: "UI: tweak spacing" },
      { number: 1, title: "Rework summary layout" },
    ]);
    expect(out).toBe(
      "# Release Unreleased\n\n## Maintenance\n\n- Rework summary layout (#1)\n- UI: tweak spacing (#2)\n",
    );
  });

  it("never emits personal names from authors or mentions", () => {
    const out = synthesizeReleaseNotes([
      { number: 1, title: "feat: add CSV export by @jdoe", author: "Jane Doe" },
      { number: 2, title: "fix: handle CRLF (thanks @octo-cat)", author: "octo-cat" },
    ]);
    expect(out).not.toMatch(/jdoe|Jane|Doe|octo-cat|@/);
    expect(out).toContain("- Add CSV export (#1)\n");
    expect(out).toContain("- Handle CRLF (#2)\n");
  });

  it("links PR references when a repository URL is given", () => {
    const out = synthesizeReleaseNotes([{ number: 42, title: "feat: add badges" }], {
      repoUrl: "https://example.test/org/repo/",
    });
    expect(out).toContain("- Add badges ([#42](https://example.test/org/repo/pull/42))\n");
  });

  it("drops PRs whose title is empty after cleaning", () => {
    const out = synthesizeReleaseNotes([
      { number: 1, title: "[WIP] (#1)" },
      { number: 2, title: "feat: " },
      { number: 3, title: "@someone" },
    ]);
    expect(out).toBe("# Release Unreleased\n\nNo user-facing changes.\n");
  });

  it("is deterministic regardless of input order and does not mutate input", () => {
    const prs: ReleasePr[] = [
      { number: 30, title: "feat: zeta feature", labels: ["feature"] },
      { number: 10, title: "feat: alpha feature" },
      { number: 20, title: "fix: beta bug" },
      { number: 5, title: "docs: clarify setup" },
    ];
    const snapshot = JSON.stringify(prs);
    const forward = synthesizeReleaseNotes(prs);
    expect(synthesizeReleaseNotes([...prs].reverse())).toBe(forward);
    expect(JSON.stringify(prs)).toBe(snapshot);
    expect(forward).toBe(
      [
        "# Release Unreleased",
        "",
        "## Highlights",
        "",
        "- Alpha feature (#10)",
        "- Zeta feature (#30)",
        "",
        "## Bug Fixes",
        "",
        "- Beta bug (#20)",
        "",
        "## Maintenance",
        "",
        "- Clarify setup (#5)",
        "",
      ].join("\n"),
    );
  });
});
