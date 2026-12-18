import { describe, expect, it } from "vitest";
import {
  detectWorkspaceImpact,
  detectWorkspacePackages,
  findOwningPackage,
  mapPathsToPackages,
} from "../src/monorepo_workspace_detector.js";
import type { WorkspacePackage } from "../src/monorepo_workspace_detector.js";

function summarize(packages: readonly WorkspacePackage[]): string[] {
  return packages.map((pkg) => `${pkg.ecosystem}:${pkg.root}:${pkg.name}`);
}

const pkgJson = (name: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name, version: "1.0.0", ...extra });

describe("detectWorkspacePackages: JavaScript", () => {
  it("detects npm workspaces from the root package.json array form", () => {
    const packages = detectWorkspacePackages({
      "package.json": pkgJson("monorepo", { workspaces: ["packages/*"] }),
      "packages/ui/package.json": pkgJson("@acme/ui"),
      "packages/core/package.json": pkgJson("@acme/core"),
      "tools/script/package.json": pkgJson("not-a-member"),
    });
    expect(packages).toEqual([
      { name: "@acme/core", root: "packages/core", ecosystem: "npm", manifest: "packages/core/package.json" },
      { name: "@acme/ui", root: "packages/ui", ecosystem: "npm", manifest: "packages/ui/package.json" },
    ]);
  });

  it("detects yarn from the object form, yarn.lock and negated globs", () => {
    const packages = detectWorkspacePackages({
      "package.json": pkgJson("root", { workspaces: { packages: ["apps/**", "!apps/legacy"] } }),
      "yarn.lock": "",
      "apps/web/package.json": pkgJson("web"),
      "apps/web/admin/package.json": pkgJson("admin"),
      "apps/legacy/package.json": pkgJson("legacy"),
    });
    expect(summarize(packages)).toEqual(["yarn:apps/web:web", "yarn:apps/web/admin:admin"]);
  });

  it("detects pnpm workspaces from pnpm-workspace.yaml with comments and quotes", () => {
    const packages = detectWorkspacePackages({
      "package.json": pkgJson("root"),
      "pnpm-workspace.yaml": [
        "# workspace layout",
        "packages:",
        "  - 'packages/*' # libraries",
        '  - "apps/*"',
        "  - '!packages/internal'",
        "catalog:",
        "  - not-a-glob/*",
      ].join("\n"),
      "packages/a/package.json": pkgJson("a"),
      "packages/internal/package.json": pkgJson("internal"),
      "apps/site/package.json": pkgJson("site"),
      "not-a-glob/x/package.json": pkgJson("x"),
    });
    expect(summarize(packages)).toEqual(["pnpm:apps/site:site", "pnpm:packages/a:a"]);
  });

  it("supports pnpm flow-style package lists", () => {
    const packages = detectWorkspacePackages({
      "pnpm-workspace.yaml": "packages: ['libs/*', \"tools/cli\"]\n",
      "libs/one/package.json": pkgJson("one"),
      "tools/cli/package.json": pkgJson("cli"),
    });
    expect(summarize(packages)).toEqual(["pnpm:libs/one:one", "pnpm:tools/cli:cli"]);
  });

  it("prefers the packageManager field over lockfile heuristics", () => {
    const packages = detectWorkspacePackages({
      "package.json": pkgJson("root", { packageManager: "yarn@4.1.0", workspaces: ["pkgs/*"] }),
      "pnpm-lock.yaml": "",
      "pkgs/a/package.json": pkgJson("a"),
    });
    expect(summarize(packages)).toEqual(["yarn:pkgs/a:a"]);
  });

  it("treats every package.json as a package when no workspace is declared", () => {
    const packages = detectWorkspacePackages({
      "package.json": pkgJson("single"),
      "examples/demo/package.json": JSON.stringify({ private: true }),
      "node_modules/left-pad/package.json": pkgJson("left-pad"),
      "broken/package.json": "{ not json",
    });
    expect(summarize(packages)).toEqual(["npm:.:single", "npm:examples/demo:examples/demo"]);
  });
});

describe("detectWorkspacePackages: Python, Go and Rust", () => {
  it("reads pyproject, poetry, setup.cfg and setup.py names", () => {
    const packages = detectWorkspacePackages({
      "services/api/pyproject.toml": '[project]\nname = "api"  # the api\nversion = "0.1"\n',
      "services/worker/pyproject.toml": "[tool.poetry]\nname = 'worker'\n",
      "libs/cfg/setup.cfg": "[metadata]\nname = cfg-lib\n",
      "libs/legacy/setup.py": "from setuptools import setup\nsetup(name='legacy', version='1')\n",
      "tools/pyproject.toml": "[tool.ruff]\nline-length = 100\n",
    });
    expect(summarize(packages)).toEqual([
      "python:libs/cfg:cfg-lib",
      "python:libs/legacy:legacy",
      "python:services/api:api",
      "python:services/worker:worker",
    ]);
  });

  it("prefers pyproject.toml over setup.py in the same directory", () => {
    const [pkg] = detectWorkspacePackages({
      "lib/setup.py": "setup(name='old-name')",
      "lib/pyproject.toml": '[project]\nname = "new-name"\n',
    });
    expect(pkg).toEqual({ name: "new-name", root: "lib", ecosystem: "python", manifest: "lib/pyproject.toml" });
  });

  it("honours uv workspace members and excludes with multi-line arrays", () => {
    const packages = detectWorkspacePackages({
      "pyproject.toml": [
        "[project]",
        'name = "root-app"',
        "[tool.uv.workspace]",
        "members = [",
        '  "packages/*",  # all packages',
        "]",
        'exclude = ["packages/scratch"]',
      ].join("\n"),
      "packages/alpha/pyproject.toml": '[project]\nname = "alpha"\n',
      "packages/scratch/pyproject.toml": '[project]\nname = "scratch"\n',
      "other/pyproject.toml": '[project]\nname = "other"\n',
    });
    expect(summarize(packages)).toEqual(["python:.:root-app", "python:packages/alpha:alpha"]);
  });

  it("reads go modules and restricts them to go.work use directives", () => {
    const packages = detectWorkspacePackages({
      "go.work": "go 1.22\n\nuse (\n\t./svc/auth // auth service\n\t./lib\n)\nuse ./tools\n",
      "svc/auth/go.mod": "module example.com/svc/auth\n\ngo 1.22\n",
      "lib/go.mod": "module example.com/lib\n",
      "tools/go.mod": "module example.com/tools\n",
      "scratch/go.mod": "module example.com/scratch\n",
    });
    expect(summarize(packages)).toEqual([
      "go:lib:example.com/lib",
      "go:svc/auth:example.com/svc/auth",
      "go:tools:example.com/tools",
    ]);
  });

  it("treats every go.mod as a module when there is no go.work", () => {
    const packages = detectWorkspacePackages({
      "go.mod": "module example.com/root\n",
      "cmd/tool/go.mod": "module example.com/tool\n",
    });
    expect(summarize(packages)).toEqual(["go:.:example.com/root", "go:cmd/tool:example.com/tool"]);
  });

  it("reads cargo workspace members, excludes and the root package", () => {
    const packages = detectWorkspacePackages({
      "Cargo.toml": [
        "[package]",
        'name = "cli"',
        "",
        "[workspace]",
        'members = ["crates/*", "xtask"]',
        "exclude = ['crates/experimental']",
        "",
        "[[bin]]",
        'name = "ignored-bin"',
      ].join("\n"),
      "crates/parser/Cargo.toml": '[package]\nname = "parser"\nversion.workspace = true\n',
      "crates/experimental/Cargo.toml": '[package]\nname = "experimental"\n',
      "xtask/Cargo.toml": '[package]\nname = "xtask"\n',
      "vendor/dep/Cargo.toml": '[package]\nname = "dep"\n',
    });
    expect(summarize(packages)).toEqual(["rust:.:cli", "rust:crates/parser:parser", "rust:xtask:xtask"]);
  });

  it("skips virtual cargo manifests that declare no package", () => {
    const packages = detectWorkspacePackages({
      "Cargo.toml": '[workspace]\nmembers = ["a"]\n',
      "a/Cargo.toml": '[package]\nname = "a"\n',
    });
    expect(summarize(packages)).toEqual(["rust:a:a"]);
  });

  it("detects a polyglot repository and orders packages by root then ecosystem", () => {
    const files = {
      "package.json": pkgJson("root", { workspaces: ["web"] }),
      "web/package.json": pkgJson("web"),
      "web/pyproject.toml": '[project]\nname = "web-py"\n',
      "api/go.mod": "module example.com/api\n",
      "engine/Cargo.toml": '[package]\nname = "engine"\n',
    };
    expect(summarize(detectWorkspacePackages(files))).toEqual([
      "go:api:example.com/api",
      "rust:engine:engine",
      "npm:web:web",
      "python:web:web-py",
    ]);
    const reordered = Object.fromEntries(Object.entries(files).reverse());
    expect(detectWorkspacePackages(reordered)).toEqual(detectWorkspacePackages(files));
  });

  it("normalizes manifest paths and ignores invalid input", () => {
    expect(
      summarize(
        detectWorkspacePackages({
          ".\\libs\\a\\Cargo.toml": '[package]\nname = "a"\n',
          "../outside/Cargo.toml": '[package]\nname = "outside"\n',
          "b/Cargo.toml": 42 as unknown as string,
        }),
      ),
    ).toEqual(["rust:libs/a:a"]);
    expect(detectWorkspacePackages({})).toEqual([]);
    expect(detectWorkspacePackages(null as unknown as Record<string, string>)).toEqual([]);
  });
});

describe("mapPathsToPackages", () => {
  const packages: WorkspacePackage[] = [
    { name: "app", root: "packages/app", ecosystem: "pnpm", manifest: "packages/app/package.json" },
    { name: "feature", root: "packages/app/feature", ecosystem: "pnpm", manifest: "packages/app/feature/package.json" },
    { name: "core", root: "packages/core", ecosystem: "pnpm", manifest: "packages/core/package.json" },
  ];

  it("groups changed files and failing tests by the deepest owning package", () => {
    const impact = mapPathsToPackages(packages, {
      changedFiles: ["packages/app/feature/x.ts", "packages/core/src/b.ts", "packages/core/src/a.ts", "README.md"],
      failingTests: ["packages/app/test/app.test.ts:12:5", "packages/core/src/a.test.ts"],
    });
    expect(impact).toEqual({
      packages: [
        { package: packages[0], changedFiles: [], failingTests: ["packages/app/test/app.test.ts"] },
        { package: packages[1], changedFiles: ["packages/app/feature/x.ts"], failingTests: [] },
        {
          package: packages[2],
          changedFiles: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
          failingTests: ["packages/core/src/a.test.ts"],
        },
      ],
      unowned: { changedFiles: ["README.md"], failingTests: [] },
    });
  });

  it("does not match sibling directories that share a name prefix", () => {
    const impact = mapPathsToPackages(packages, { changedFiles: ["packages/core-utils/index.ts"] });
    expect(impact.packages).toEqual([]);
    expect(impact.unowned.changedFiles).toEqual(["packages/core-utils/index.ts"]);
  });

  it("normalizes separators, dot segments and duplicates", () => {
    const impact = mapPathsToPackages(packages, {
      changedFiles: ["packages\\core\\src\\a.ts", "./packages/core/./src/a.ts", "packages/app/../core/src/a.ts"],
    });
    expect(impact.packages).toEqual([{ package: packages[2], changedFiles: ["packages/core/src/a.ts"], failingTests: [] }]);
  });

  it("relativizes absolute paths against repoRoot and leaves others unowned", () => {
    const impact = mapPathsToPackages(packages, {
      repoRoot: "/home/runner/work/repo/",
      failingTests: [
        "/home/runner/work/repo/packages/core/src/a.test.ts:3",
        "/tmp/other/packages/core/a.test.ts",
        "../escape.ts",
      ],
    });
    expect(impact.packages.map((entry) => entry.failingTests)).toEqual([["packages/core/src/a.test.ts"]]);
    expect(impact.unowned.failingTests).toEqual(["../escape.ts", "/tmp/other/packages/core/a.test.ts"]);
  });

  it("handles Windows absolute repo roots", () => {
    const impact = mapPathsToPackages(packages, {
      repoRoot: "D:\\a\\repo",
      changedFiles: ["D:\\a\\repo\\packages\\app\\index.ts"],
    });
    expect(impact.packages.map((entry) => entry.changedFiles)).toEqual([["packages/app/index.ts"]]);
  });

  it("lets a root package own otherwise unowned files", () => {
    const withRoot: WorkspacePackage[] = [
      ...packages,
      { name: "cli", root: ".", ecosystem: "rust", manifest: "Cargo.toml" },
    ];
    const impact = mapPathsToPackages(withRoot, { changedFiles: ["src/main.rs", "packages/core/a.ts"] });
    expect(impact.packages.map((entry) => [entry.package.name, entry.changedFiles])).toEqual([
      ["cli", ["src/main.rs"]],
      ["core", ["packages/core/a.ts"]],
    ]);
    expect(impact.unowned.changedFiles).toEqual([]);
  });

  it("ignores empty and non-string entries and tolerates missing lists", () => {
    const impact = mapPathsToPackages(packages, {
      changedFiles: ["", "   ", 7 as unknown as string],
    });
    expect(impact).toEqual({ packages: [], unowned: { changedFiles: [], failingTests: [] } });
    expect(mapPathsToPackages([], {})).toEqual({ packages: [], unowned: { changedFiles: [], failingTests: [] } });
  });

  it("is independent of input order and does not mutate inputs", () => {
    const input = { changedFiles: ["packages/core/b.ts", "packages/app/a.ts"], failingTests: [] };
    const frozenPackages = Object.freeze([...packages].reverse());
    const first = mapPathsToPackages(frozenPackages, input);
    const second = mapPathsToPackages(packages, { changedFiles: [...input.changedFiles].reverse() });
    expect(first).toEqual(second);
    expect(input.changedFiles).toEqual(["packages/core/b.ts", "packages/app/a.ts"]);
  });
});

describe("findOwningPackage", () => {
  const packages: WorkspacePackage[] = [
    { name: "web", root: "web", ecosystem: "npm", manifest: "web/package.json" },
    { name: "web-py", root: "web", ecosystem: "python", manifest: "web/pyproject.toml" },
    { name: "api", root: "services/api", ecosystem: "go", manifest: "services/api/go.mod" },
  ];

  it("returns the deepest owner with a deterministic ecosystem tie-break", () => {
    expect(findOwningPackage("web/src/app.ts", packages)?.name).toBe("web");
    expect(findOwningPackage("web/src/app.ts", [...packages].reverse())?.name).toBe("web");
    expect(findOwningPackage("services/api/main_test.go:42", packages)?.name).toBe("api");
    expect(findOwningPackage("/ci/repo/services/api/x.go", packages, "/ci/repo")?.name).toBe("api");
  });

  it("returns null for unowned or invalid paths", () => {
    expect(findOwningPackage("docs/index.md", packages)).toBeNull();
    expect(findOwningPackage("/abs/web/x.ts", packages)).toBeNull();
    expect(findOwningPackage("", packages)).toBeNull();
    expect(findOwningPackage(undefined as unknown as string, packages)).toBeNull();
  });
});

describe("detectWorkspaceImpact", () => {
  it("maps changes end to end across ecosystems", () => {
    const impact = detectWorkspaceImpact(
      {
        "package.json": pkgJson("root", { workspaces: ["packages/*"] }),
        "packages/ui/package.json": pkgJson("@acme/ui"),
        "go.work": "use ./svc\n",
        "svc/go.mod": "module example.com/svc\n",
        "crates/core/Cargo.toml": '[package]\nname = "core"\n',
      },
      {
        changedFiles: ["packages/ui/button.tsx", "svc/handler.go", ".github/workflows/ci.yml"],
        failingTests: ["crates/core/tests/it.rs", "svc/handler_test.go"],
      },
    );
    expect(
      impact.packages.map((entry) => ({
        name: entry.package.name,
        ecosystem: entry.package.ecosystem,
        changedFiles: entry.changedFiles,
        failingTests: entry.failingTests,
      })),
    ).toEqual([
      { name: "core", ecosystem: "rust", changedFiles: [], failingTests: ["crates/core/tests/it.rs"] },
      { name: "@acme/ui", ecosystem: "npm", changedFiles: ["packages/ui/button.tsx"], failingTests: [] },
      {
        name: "example.com/svc",
        ecosystem: "go",
        changedFiles: ["svc/handler.go"],
        failingTests: ["svc/handler_test.go"],
      },
    ]);
    expect(impact.unowned).toEqual({ changedFiles: [".github/workflows/ci.yml"], failingTests: [] });
  });
});
