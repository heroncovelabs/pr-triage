import { describe, expect, it } from "vitest";
import {
  buildCodeownerRoutingResolverTool,
  resolveCodeownerRouting,
  type CodeownerRoutingRule,
} from "../src/codeowner_routing_resolver.js";

const rules: CodeownerRoutingRule[] = [
  { pattern: "*", owners: ["@acme/core"] },
  { pattern: "/src/api/", owners: ["@acme/api", "@acme/backend"] },
  { pattern: "*.md", owners: ["@acme/docs"] },
  { pattern: "/src/api/legacy/", owners: [] },
];

describe("resolveCodeownerRouting", () => {
  it("routes each changed path to the owners of its last matching rule", () => {
    const result = resolveCodeownerRouting(rules, [
      "src/api/users.ts",
      "README.md",
      "src/web/app.ts",
    ]);
    expect(result.routes).toEqual([
      { path: "README.md", teams: ["@acme/docs"] },
      { path: "src/api/users.ts", teams: ["@acme/api", "@acme/backend"] },
      { path: "src/web/app.ts", teams: ["@acme/core"] },
    ]);
    expect(result.teams).toEqual(["@acme/api", "@acme/backend", "@acme/core", "@acme/docs"]);
    expect(result.unownedPaths).toEqual([]);
  });

  it("lets a later rule override an earlier one, including with no owners", () => {
    const result = resolveCodeownerRouting(rules, ["src/api/legacy/old.ts", "src/api/notes.md"]);
    expect(result.routes).toEqual([
      { path: "src/api/legacy/old.ts", teams: [] },
      { path: "src/api/notes.md", teams: ["@acme/docs"] },
    ]);
    expect(result.unownedPaths).toEqual(["src/api/legacy/old.ts"]);
  });

  it("reports paths matched by no rule as unowned", () => {
    const result = resolveCodeownerRouting([{ pattern: "/docs/", owners: ["@acme/docs"] }], [
      "src/index.ts",
      "docs/guide.md",
    ]);
    expect(result.routes).toEqual([
      { path: "docs/guide.md", teams: ["@acme/docs"] },
      { path: "src/index.ts", teams: [] },
    ]);
    expect(result.teams).toEqual(["@acme/docs"]);
    expect(result.unownedPaths).toEqual(["src/index.ts"]);
  });

  it("accepts raw CODEOWNERS text", () => {
    const text = [
      "# Global owners",
      "*            @acme/core",
      "",
      "/infra/**    @acme/platform @acme/sre # deploy tooling",
      "!ignored.ts  @acme/nobody",
    ].join("\n");
    const result = resolveCodeownerRouting(text, ["infra/k8s/deploy.yaml", "ignored.ts"]);
    expect(result.routes).toEqual([
      { path: "ignored.ts", teams: ["@acme/core"] },
      { path: "infra/k8s/deploy.yaml", teams: ["@acme/platform", "@acme/sre"] },
    ]);
  });

  it("normalizes, de-duplicates and sorts paths deterministically", () => {
    const result = resolveCodeownerRouting(rules, [
      "./src/web/app.ts",
      "src\\web\\app.ts",
      "/src//web/app.ts",
      "  ",
      "",
      "LICENSE",
    ]);
    expect(result.routes.map((route) => route.path)).toEqual(["LICENSE", "src/web/app.ts"]);
  });

  it("sorts and de-duplicates teams within a route", () => {
    const result = resolveCodeownerRouting(
      [{ pattern: "*.ts", owners: ["@z/team", " @a/team ", "@z/team", ""] }],
      ["main.ts"],
    );
    expect(result.routes).toEqual([{ path: "main.ts", teams: ["@a/team", "@z/team"] }]);
  });

  it("produces identical output regardless of input path order", () => {
    const paths = ["src/api/users.ts", "README.md", "src/web/app.ts", "src/api/legacy/x.ts"];
    const forward = resolveCodeownerRouting(rules, paths);
    const reversed = resolveCodeownerRouting(rules, [...paths].reverse());
    expect(reversed).toEqual(forward);
  });

  it("returns empty results for empty inputs", () => {
    expect(resolveCodeownerRouting([], ["a.ts"])).toEqual({
      routes: [{ path: "a.ts", teams: [] }],
      teams: [],
      unownedPaths: ["a.ts"],
    });
    expect(resolveCodeownerRouting(rules, [])).toEqual({ routes: [], teams: [], unownedPaths: [] });
    expect(resolveCodeownerRouting("", [])).toEqual({ routes: [], teams: [], unownedPaths: [] });
  });

  it("does not mutate its inputs", () => {
    const paths = ["b.ts", "a.ts"];
    const ruleCopy = structuredClone(rules);
    resolveCodeownerRouting(rules, paths);
    expect(paths).toEqual(["b.ts", "a.ts"]);
    expect(rules).toEqual(ruleCopy);
  });

  it("rejects malformed rules and paths", () => {
    expect(() => resolveCodeownerRouting([{ pattern: " ", owners: [] }], [])).toThrow(TypeError);
    expect(() =>
      resolveCodeownerRouting([{ pattern: "*", owners: "@acme/core" } as never], []),
    ).toThrow(/rules\[0\]\.owners/);
    expect(() => resolveCodeownerRouting({} as never, [])).toThrow(TypeError);
    expect(() => resolveCodeownerRouting(rules, "a.ts" as never)).toThrow(/paths/);
    expect(() => resolveCodeownerRouting(rules, [42] as never)).toThrow(/paths/);
  });
});

describe("buildCodeownerRoutingResolverTool", () => {
  it("binds rules and resolves like resolveCodeownerRouting", () => {
    const tool = buildCodeownerRoutingResolverTool(rules);
    const paths = ["src/api/users.ts", "docs/intro.md", "Makefile"];
    expect(tool.resolve(paths)).toEqual(resolveCodeownerRouting(rules, paths));
    expect(tool.rules.map((rule) => rule.pattern)).toEqual(rules.map((rule) => rule.pattern));
  });

  it("accepts CODEOWNERS text", () => {
    const tool = buildCodeownerRoutingResolverTool("/web/ @acme/frontend\n");
    expect(tool.resolve(["web/index.html"]).teams).toEqual(["@acme/frontend"]);
  });

  it("validates rules eagerly", () => {
    expect(() => buildCodeownerRoutingResolverTool([{ pattern: "", owners: [] }])).toThrow(
      /rules\[0\]\.pattern/,
    );
  });
});
