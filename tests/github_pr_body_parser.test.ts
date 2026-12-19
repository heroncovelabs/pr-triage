import { describe, expect, it } from "vitest";
import { parsePrBody } from "../src/github_pr_body_parser.js";

const templateBody = [
  "## Summary",
  "Adds retry support to the log fetcher.",
  "",
  "Fixes #42",
  "closes: #7",
  "",
  "## Checklist",
  "- [x] Tests added",
  "- [ ] Docs updated",
  "* [X] Lint passes",
  "",
  "## Test plan",
  "- Ran `npx vitest run`",
  "- Fetched a real log manually",
  "",
  "## Breaking changes",
  "`fetchLog` now returns a Promise.",
].join("\n");

describe("parsePrBody", () => {
  it("extracts every kind of metadata from a typical template body", () => {
    expect(parsePrBody(templateBody)).toEqual({
      linkedIssues: [7, 42],
      tasks: [
        { text: "Tests added", checked: true, line: 8 },
        { text: "Docs updated", checked: false, line: 9 },
        { text: "Lint passes", checked: true, line: 10 },
      ],
      checkedTaskCount: 2,
      uncheckedTaskCount: 1,
      hasTestPlan: true,
      testPlan: "- Ran `npx vitest run`\n- Fetched a real log manually",
      isBreakingChange: true,
      breakingChanges: ["`fetchLog` now returns a Promise."],
    });
  });

  it("returns empty metadata for an empty body", () => {
    expect(parsePrBody("")).toEqual({
      linkedIssues: [],
      tasks: [],
      checkedTaskCount: 0,
      uncheckedTaskCount: 0,
      hasTestPlan: false,
      testPlan: null,
      isBreakingChange: false,
      breakingChanges: [],
    });
  });

  it("is deterministic and handles CRLF line endings", () => {
    const crlf = templateBody.replace(/\n/g, "\r\n");
    expect(parsePrBody(crlf)).toEqual(parsePrBody(templateBody));
    expect(parsePrBody(templateBody)).toEqual(parsePrBody(templateBody));
  });

  describe("linked issues", () => {
    it("accepts every GitHub closing keyword case-insensitively", () => {
      const body = [
        "close #1", "closes #2", "closed #3",
        "fix #4", "FIXES #5", "Fixed #6",
        "resolve #7", "Resolves #8", "resolved #9",
      ].join("\n");
      expect(parsePrBody(body).linkedIssues).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it("finds several references on one line, sorted and deduplicated", () => {
      const body = "Fixes #30, fixes #4 and resolves #30.\nCloses:#12";
      expect(parsePrBody(body).linkedIssues).toEqual([4, 12, 30]);
    });

    it("ignores plain mentions, cross-repo references and non-keywords", () => {
      const body = [
        "Related to #5",
        "See #6",
        "Fixes octo/repo#7",
        "prefix #8",
        "hotfix #9",
        "Fixes #10abc",
        "Fixes #0",
        "Fixes # 11",
      ].join("\n");
      expect(parsePrBody(body).linkedIssues).toEqual([]);
    });

    it("ignores references in HTML comments, code fences and inline code", () => {
      const body = [
        "<!-- Fixes #1 -->",
        "<!--",
        "Closes #2",
        "-->",
        "```",
        "Resolves #3",
        "```",
        "~~~~md",
        "fixes #4",
        "~~~~",
        "Use `Fixes #5` to link issues.",
        "Fixes #6",
      ].join("\n");
      expect(parsePrBody(body).linkedIssues).toEqual([6]);
    });

    it("treats an unterminated HTML comment as hiding the rest of the body", () => {
      expect(parsePrBody("Fixes #1\n<!-- Fixes #2\nCloses #3").linkedIssues).toEqual([1]);
    });

    it("treats an unclosed code fence as running to the end of the body", () => {
      expect(parsePrBody("Fixes #1\n```\nFixes #2").linkedIssues).toEqual([1]);
    });
  });

  describe("task lists", () => {
    it("supports bullet and ordered markers with nesting", () => {
      const body = ["+ [ ] plus", "  - [x] nested", "1. [x] ordered", "2) [ ] paren"].join("\n");
      expect(parsePrBody(body).tasks).toEqual([
        { text: "plus", checked: false, line: 1 },
        { text: "nested", checked: true, line: 2 },
        { text: "ordered", checked: true, line: 3 },
        { text: "paren", checked: false, line: 4 },
      ]);
    });

    it("keeps empty task text and trims surrounding whitespace", () => {
      expect(parsePrBody("- [ ]\n- [x]   spaced out   ").tasks).toEqual([
        { text: "", checked: false, line: 1 },
        { text: "spaced out", checked: true, line: 2 },
      ]);
    });

    it("rejects malformed checkboxes and plain links", () => {
      const body = ["- [y] wrong mark", "- [] empty", "-[x] no space", "[x] no bullet", "- [x]glued", "- [link](url)"].join(
        "\n",
      );
      expect(parsePrBody(body).tasks).toEqual([]);
    });

    it("keeps original line numbers when comments and fences are skipped", () => {
      const body = ["<!--", "- [x] hidden", "-->", "```", "- [ ] code", "```", "- [x] visible"].join("\n");
      expect(parsePrBody(body).tasks).toEqual([{ text: "visible", checked: true, line: 7 }]);
    });
  });

  describe("test plan", () => {
    it("recognises heading variants and stops at the next heading of the same level", () => {
      const body = ["### How has this been tested?", "Unit tests.", "#### Details", "More.", "### Other", "Ignored."].join(
        "\n",
      );
      const result = parsePrBody(body);
      expect(result.hasTestPlan).toBe(true);
      expect(result.testPlan).toBe("Unit tests.\n#### Details\nMore.");
    });

    it("recognises a bold title followed by content", () => {
      const body = "**Test Plan**\nRan the e2e suite.\n\n## Notes\nunrelated";
      expect(parsePrBody(body).testPlan).toBe("Ran the e2e suite.");
    });

    it("recognises inline labels with content on the same line", () => {
      expect(parsePrBody("Test plan: ran npm test").testPlan).toBe("ran npm test");
      expect(parsePrBody("**Testing:** manual QA").testPlan).toBe("manual QA");
    });

    it("does not count empty or placeholder sections as a test plan", () => {
      for (const body of [
        "## Test plan\n<!-- Describe how you tested -->\n## Notes",
        "## Test plan\n",
        "## Testing\nN/A",
        "Test plan: none.",
        "**Test plan**\n-",
      ]) {
        const result = parsePrBody(body);
        expect(result.hasTestPlan, body).toBe(false);
        expect(result.testPlan, body).toBeNull();
      }
    });

    it("uses the first meaningful test plan when several are present", () => {
      const body = "## Test plan\nN/A\n## Testing\nFirst real plan.\n## Test plan\nSecond plan.";
      expect(parsePrBody(body).testPlan).toBe("First real plan.");
    });

    it("ignores headings that merely mention tests or appear in code", () => {
      const body = "## Tests added\nfoo\n```md\n## Test plan\nfake\n```\nWe should test plan things.";
      expect(parsePrBody(body).hasTestPlan).toBe(false);
    });
  });

  describe("breaking changes", () => {
    it("detects conventional-commit style notices", () => {
      const body = "BREAKING CHANGE: drops Node 16\nBREAKING-CHANGE: renames --out flag";
      const result = parsePrBody(body);
      expect(result.isBreakingChange).toBe(true);
      expect(result.breakingChanges).toEqual(["drops Node 16", "renames --out flag"]);
    });

    it("detects a checked breaking-change box but not an unchecked or non-breaking one", () => {
      const checked = parsePrBody("- [ ] Bug fix\n- [x] Breaking change (fix or feature that breaks API)");
      expect(checked.breakingChanges).toEqual(["Breaking change (fix or feature that breaks API)"]);

      const unchecked = parsePrBody("- [x] Bug fix\n- [ ] Breaking change");
      expect(unchecked.isBreakingChange).toBe(false);

      const nonBreaking = parsePrBody("- [x] Non-breaking change\n- [x] non breaking change");
      expect(nonBreaking.isBreakingChange).toBe(false);
    });

    it("ignores empty or placeholder breaking sections", () => {
      for (const body of ["## Breaking changes\nNone", "## Breaking\n\n## Next\ntext", "Breaking change: N/A"]) {
        expect(parsePrBody(body).isBreakingChange, body).toBe(false);
      }
    });

    it("lists notices in body order and ignores fenced examples", () => {
      const body = [
        "- [x] Breaking change",
        "```",
        "BREAKING CHANGE: example only",
        "```",
        "## Breaking Changes",
        "Config file moved.",
      ].join("\n");
      expect(parsePrBody(body).breakingChanges).toEqual(["Breaking change", "Config file moved."]);
    });

    it("does not treat prose mentioning breaking changes as a notice", () => {
      expect(parsePrBody("This PR has no breaking changes.").isBreakingChange).toBe(false);
    });
  });
});
