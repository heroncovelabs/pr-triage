import { describe, expect, it } from "vitest";
import { matchCodeowners, parseCodeowners } from "../src/owners.js";

function owners(codeowners: string, filePath: string): string[] {
  return matchCodeowners(filePath, parseCodeowners(codeowners));
}

describe("parseCodeowners", () => {
  it("parses patterns and owners with 1-based line numbers", () => {
    const rules = parseCodeowners(
      ["# Default owners", "* @org/core", "", "/docs/ @alice docs@example.com"].join("\n"),
    );

    expect(rules).toEqual([
      { pattern: "*", owners: ["@org/core"], line: 2 },
      { pattern: "/docs/", owners: ["@alice", "docs@example.com"], line: 4 },
    ]);
  });

  it("skips comments, blank lines and strips trailing comments", () => {
    const rules = parseCodeowners(
      "  # indented comment\n\n   \n*.js @js-team # JavaScript owners\n",
    );

    expect(rules).toEqual([{ pattern: "*.js", owners: ["@js-team"], line: 4 }]);
  });

  it("handles CRLF, CR line endings, tabs and a leading BOM", () => {
    const bom = String.fromCharCode(0xfeff);
    const rules = parseCodeowners(`${bom}*.ts\t@ts\r\n*.go  @go\r*.py @py`);

    expect(rules).toEqual([
      { pattern: "*.ts", owners: ["@ts"], line: 1 },
      { pattern: "*.go", owners: ["@go"], line: 2 },
      { pattern: "*.py", owners: ["@py"], line: 3 },
    ]);
  });

  it("keeps rules without owners so they can unassign ownership", () => {
    expect(parseCodeowners("/vendor/")).toEqual([
      { pattern: "/vendor/", owners: [], line: 1 },
    ]);
  });

  it("treats \\# as a literal hash at the start of a pattern", () => {
    expect(parseCodeowners("\\#notes.md @alice")).toEqual([
      { pattern: "#notes.md", owners: ["@alice"], line: 1 },
    ]);
  });

  it("skips unsupported negation patterns", () => {
    expect(parseCodeowners("!secret.txt @alice\n*.md @docs")).toEqual([
      { pattern: "*.md", owners: ["@docs"], line: 2 },
    ]);
  });

  it("deduplicates owners while preserving their order", () => {
    expect(parseCodeowners("* @b @a @b")[0].owners).toEqual(["@b", "@a"]);
  });

  it("returns no rules for empty input", () => {
    expect(parseCodeowners("")).toEqual([]);
  });
});

describe("matchCodeowners", () => {
  it("applies last-match-wins precedence", () => {
    const codeowners = ["* @org/core", "*.js @org/js", "/src/legacy/ @org/legacy"].join("\n");

    expect(owners(codeowners, "README.md")).toEqual(["@org/core"]);
    expect(owners(codeowners, "src/app.js")).toEqual(["@org/js"]);
    expect(owners(codeowners, "src/legacy/old.js")).toEqual(["@org/legacy"]);
  });

  it("lets a later rule without owners clear ownership", () => {
    const codeowners = "* @org/core\n/vendor/";

    expect(owners(codeowners, "vendor/lib.js")).toEqual([]);
    expect(owners(codeowners, "src/lib.js")).toEqual(["@org/core"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(owners("*.go @go", "src/index.ts")).toEqual([]);
    expect(matchCodeowners("src/index.ts", [])).toEqual([]);
    expect(owners("* @all", "")).toEqual([]);
  });

  it("matches slash-free patterns at any depth", () => {
    const codeowners = "*.md @docs\nMakefile @build";

    expect(owners(codeowners, "README.md")).toEqual(["@docs"]);
    expect(owners(codeowners, "a/b/c/guide.md")).toEqual(["@docs"]);
    expect(owners(codeowners, "tools/Makefile")).toEqual(["@build"]);
    expect(owners(codeowners, "README.mdx")).toEqual([]);
  });

  it("anchors patterns with a leading slash to the repository root", () => {
    const codeowners = "/build/logs/ @ops";

    expect(owners(codeowners, "build/logs/out.txt")).toEqual(["@ops"]);
    expect(owners(codeowners, "build/logs/nested/out.txt")).toEqual(["@ops"]);
    expect(owners(codeowners, "sub/build/logs/out.txt")).toEqual([]);
  });

  it("anchors patterns with an inner slash to the repository root", () => {
    const codeowners = "docs/api @api";

    expect(owners(codeowners, "docs/api/index.md")).toEqual(["@api"]);
    expect(owners(codeowners, "docs/api")).toEqual(["@api"]);
    expect(owners(codeowners, "web/docs/api/index.md")).toEqual([]);
  });

  it("matches trailing-slash directories anywhere in the tree", () => {
    const codeowners = "apps/ @octocat";

    expect(owners(codeowners, "apps/web/main.ts")).toEqual(["@octocat"]);
    expect(owners(codeowners, "packages/apps/x.ts")).toEqual(["@octocat"]);
    expect(owners(codeowners, "apps")).toEqual([]);
    expect(owners(codeowners, "myapps/x.ts")).toEqual([]);
  });

  it("limits dir/* to direct children", () => {
    const codeowners = "docs/* @docs";

    expect(owners(codeowners, "docs/getting-started.md")).toEqual(["@docs"]);
    expect(owners(codeowners, "docs/build-app/troubleshooting.md")).toEqual([]);
  });

  it("supports ** for any number of directories", () => {
    const codeowners = ["**/logs @logs", "/data/** @data", "a/**/z.txt @z"].join("\n");

    expect(owners(codeowners, "logs/today.log")).toEqual(["@logs"]);
    expect(owners(codeowners, "deep/nested/logs/today.log")).toEqual(["@logs"]);
    expect(owners(codeowners, "data/x/y/z.csv")).toEqual(["@data"]);
    expect(owners(codeowners, "a/z.txt")).toEqual(["@z"]);
    expect(owners(codeowners, "a/b/c/z.txt")).toEqual(["@z"]);
    expect(owners(codeowners, "b/z.txt")).toEqual([]);
  });

  it("does not let a single * or ? cross directory boundaries", () => {
    const codeowners = "/src/*.ts @ts\n/lib/v?.js @v";

    expect(owners(codeowners, "src/index.ts")).toEqual(["@ts"]);
    expect(owners(codeowners, "src/nested/index.ts")).toEqual([]);
    expect(owners(codeowners, "lib/v1.js")).toEqual(["@v"]);
    expect(owners(codeowners, "lib/v10.js")).toEqual([]);
  });

  it("treats regular-expression metacharacters literally", () => {
    const codeowners = "/pkg/a+b(1).[x]$ @meta";

    expect(owners(codeowners, "pkg/a+b(1).[x]$")).toEqual(["@meta"]);
    expect(owners(codeowners, "pkg/aab(1).[x]$")).toEqual([]);
  });

  it("is case-sensitive", () => {
    expect(owners("/Docs/ @docs", "docs/readme.md")).toEqual([]);
  });

  it("normalizes leading ./, leading slashes and backslashes in file paths", () => {
    const codeowners = "/src/ @src";

    expect(owners(codeowners, "./src/a.ts")).toEqual(["@src"]);
    expect(owners(codeowners, "/src/a.ts")).toEqual(["@src"]);
    expect(owners(codeowners, "src\\nested\\a.ts")).toEqual(["@src"]);
  });

  it("returns a copy so callers cannot mutate the rules", () => {
    const rules = parseCodeowners("* @org/core");
    matchCodeowners("a.ts", rules).push("@intruder");

    expect(rules[0].owners).toEqual(["@org/core"]);
  });

  it("is deterministic across repeated calls", () => {
    const rules = parseCodeowners("* @a\n/src/ @b\n*.test.ts @c");
    const paths = ["src/x.test.ts", "src/x.ts", "README.md"];
    const first = paths.map((path) => matchCodeowners(path, rules));
    const second = paths.map((path) => matchCodeowners(path, rules));

    expect(first).toEqual([["@c"], ["@b"], ["@a"]]);
    expect(second).toEqual(first);
  });
});
