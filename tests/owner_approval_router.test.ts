import { describe, expect, it } from "vitest";
import { parseCodeowners, routeRequiredApprovals } from "../src/owner_approval_router.js";

const CODEOWNERS = [
  "# Default owners",
  "*                 @acme/core",
  "/docs/            @acme/docs",
  "*.md              @acme/docs @acme/writers",
  "/src/api/**       @acme/api @alice",
  "/src/api/legacy/  @acme/legacy",
  "/scripts/         @bob dev@example.com",
].join("\n");

const rules = parseCodeowners(CODEOWNERS);

describe("parseCodeowners", () => {
  it("parses rules with patterns, owners and source lines, skipping comments", () => {
    expect(rules).toHaveLength(6);
    expect(rules[0]).toEqual({ pattern: "*", owners: ["@acme/core"], line: 2 });
    expect(rules[3]).toEqual({ pattern: "/src/api/**", owners: ["@acme/api", "@alice"], line: 5 });
  });

  it("returns no rules for empty or comment-only input", () => {
    expect(parseCodeowners("")).toEqual([]);
    expect(parseCodeowners("# only a comment\n\n   \n")).toEqual([]);
  });
});

describe("routeRequiredApprovals", () => {
  it("applies last-match-wins per file and requires each owning team", () => {
    const routing = routeRequiredApprovals({
      rules,
      changedFiles: ["src/api/users.ts", "src/main.ts"],
    });
    expect(routing.files).toEqual([
      { path: "src/api/users.ts", teams: ["@acme/api"] },
      { path: "src/main.ts", teams: ["@acme/core"] },
    ]);
    expect(routing.requiredTeams).toEqual(["@acme/api", "@acme/core"]);
    expect(routing.missingTeams).toEqual(["@acme/api", "@acme/core"]);
    expect(routing.approvedTeams).toEqual([]);
    expect(routing.satisfied).toBe(false);
  });

  it("lets a later, more specific rule override an earlier one", () => {
    const routing = routeRequiredApprovals({
      rules,
      changedFiles: ["src/api/legacy/old.ts"],
    });
    expect(routing.files).toEqual([{ path: "src/api/legacy/old.ts", teams: ["@acme/legacy"] }]);
    expect(routing.requiredTeams).toEqual(["@acme/legacy"]);
  });

  it("picks a single team that covers several multi-owner files", () => {
    const routing = routeRequiredApprovals({
      rules: parseCodeowners("*.md @acme/docs @acme/writers\n/docs/ @acme/docs\n"),
      changedFiles: ["README.md", "docs/guide.txt"],
    });
    expect(routing.requiredTeams).toEqual(["@acme/docs"]);
    expect(routing.missingTeams).toEqual(["@acme/docs"]);
  });

  it("prefers teams that already approved when an alternative owner exists", () => {
    const routing = routeRequiredApprovals({
      rules,
      changedFiles: ["CHANGELOG.md"],
      approvals: ["@acme/writers"],
    });
    expect(routing.requiredTeams).toEqual(["@acme/writers"]);
    expect(routing.approvedTeams).toEqual(["@acme/writers"]);
    expect(routing.missingTeams).toEqual([]);
    expect(routing.satisfied).toBe(true);
  });

  it("reports only the approvals that are still missing", () => {
    const routing = routeRequiredApprovals({
      rules,
      changedFiles: ["src/api/users.ts", "src/main.ts", "docs/intro.txt"],
      approvals: ["@acme/core", "@acme/unrelated"],
    });
    expect(routing.requiredTeams).toEqual(["@acme/api", "@acme/core", "@acme/docs"]);
    expect(routing.approvedTeams).toEqual(["@acme/core"]);
    expect(routing.missingTeams).toEqual(["@acme/api", "@acme/docs"]);
    expect(routing.satisfied).toBe(false);
  });

  it("drops redundant approved teams from the required set", () => {
    const routing = routeRequiredApprovals({
      rules: parseCodeowners("*.md @acme/docs @acme/writers\n"),
      changedFiles: ["a.md", "b.md"],
      approvals: ["@acme/docs", "@acme/writers"],
    });
    expect(routing.requiredTeams).toEqual(["@acme/docs"]);
    expect(routing.satisfied).toBe(true);
  });

  it("finds a minimal cover across overlapping owner groups", () => {
    const routing = routeRequiredApprovals({
      rules: parseCodeowners(
        ["/a/ @t/x @t/y", "/b/ @t/y @t/z", "/c/ @t/z @t/w", "/d/ @t/y"].join("\n"),
      ),
      changedFiles: ["a/1", "b/1", "c/1", "d/1"],
    });
    expect(routing.requiredTeams).toEqual(["@t/w", "@t/y"]);
  });

  it("treats files without team owners as unowned and ignores user owners", () => {
    const routing = routeRequiredApprovals({
      rules,
      changedFiles: ["scripts/release.sh"],
    });
    expect(routing.files).toEqual([{ path: "scripts/release.sh", teams: [] }]);
    expect(routing.unownedFiles).toEqual(["scripts/release.sh"]);
    expect(routing.requiredTeams).toEqual([]);
    expect(routing.satisfied).toBe(true);
  });

  it("reports every file as unowned when no rule matches", () => {
    const routing = routeRequiredApprovals({
      rules: parseCodeowners("/docs/ @acme/docs\n"),
      changedFiles: ["src/a.ts", "src/b.ts"],
    });
    expect(routing.unownedFiles).toEqual(["src/a.ts", "src/b.ts"]);
    expect(routing.requiredTeams).toEqual([]);
  });

  it("handles an empty change set", () => {
    expect(routeRequiredApprovals({ rules, changedFiles: [] })).toEqual({
      files: [],
      requiredTeams: [],
      approvedTeams: [],
      missingTeams: [],
      unownedFiles: [],
      satisfied: true,
    });
  });

  it("deduplicates and sorts changed files deterministically", () => {
    const forward = routeRequiredApprovals({
      rules,
      changedFiles: ["src/main.ts", "docs/a.txt", "src/main.ts"],
    });
    const reversed = routeRequiredApprovals({
      rules,
      changedFiles: ["docs/a.txt", "src/main.ts"],
    });
    expect(forward.files.map((file) => file.path)).toEqual(["docs/a.txt", "src/main.ts"]);
    expect(forward).toEqual(reversed);
  });

  it("does not mutate its inputs", () => {
    const changedFiles = ["src/main.ts", "README.md"];
    const approvals = ["@acme/docs"];
    const snapshot = JSON.stringify(rules);
    routeRequiredApprovals({ rules, changedFiles, approvals });
    expect(changedFiles).toEqual(["src/main.ts", "README.md"]);
    expect(approvals).toEqual(["@acme/docs"]);
    expect(JSON.stringify(rules)).toBe(snapshot);
  });
});
