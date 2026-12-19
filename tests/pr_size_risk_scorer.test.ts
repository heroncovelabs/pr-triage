import { describe, expect, it } from "vitest";
import {
  isCiWorkflowPath,
  isLockfilePath,
  recommendPrSplits,
  scorePrRisk,
  type PrFileChange,
} from "../src/pr_size_risk_scorer.js";

const change = (path: string, added: number, deleted = 0): PrFileChange => ({ path, added, deleted });

const riskyPr: PrFileChange[] = [
  change(".github/workflows/ci.yml", 5, 1),
  change("package-lock.json", 300, 200),
  change("db/migrations/001_users.sql", 40),
  change("src/auth/session.ts", 120, 30),
  change("src/api/users.ts", 200, 50),
];

describe("scorePrRisk", () => {
  it("scores a small, well-tested PR as low risk with no splits", () => {
    expect(scorePrRisk([change("src/util.ts", 10, 2), change("tests/util.test.ts", 8)])).toEqual({
      riskScore: 0,
      riskTier: "low",
      totals: { files: 2, added: 18, deleted: 2, changedLines: 20 },
      surfaces: { ci: [], lockfile: [], migration: [], auth: [] },
      testToSourceRatio: 0.6667,
      factors: [],
      splitRecommendations: [],
    });
  });

  it("scores a medium PR from size and a thin test ratio", () => {
    const result = scorePrRisk([change("src/a.ts", 150, 50), change("tests/a.test.ts", 30)]);
    expect(result.factors).toEqual([
      { id: "size", points: 20, detail: "230 changed lines" },
      { id: "tests", points: 10, detail: "test-to-source line ratio 0.15" },
    ]);
    expect(result.riskScore).toBe(30);
    expect(result.riskTier).toBe("medium");
  });

  it("reaches the high tier at exactly 50 points", () => {
    const result = scorePrRisk([change("src/auth/login.ts", 300, 100)]);
    expect(result.factors.map((f) => [f.id, f.points])).toEqual([
      ["size", 20],
      ["auth", 15],
      ["tests", 15],
    ]);
    expect(result.riskScore).toBe(50);
    expect(result.riskTier).toBe("high");
  });

  it("scores a PR touching every sensitive surface as critical", () => {
    const result = scorePrRisk(riskyPr);
    expect(result.surfaces).toEqual({
      ci: [".github/workflows/ci.yml"],
      lockfile: ["package-lock.json"],
      migration: ["db/migrations/001_users.sql"],
      auth: ["src/auth/session.ts"],
    });
    expect(result.factors).toEqual([
      { id: "size", points: 40, detail: "946 changed lines" },
      { id: "ci", points: 10, detail: "CI workflow changes in 1 file" },
      { id: "lockfile", points: 5, detail: "Dependency lockfile updates in 1 file" },
      { id: "migration", points: 15, detail: "Database migrations in 1 file" },
      { id: "auth", points: 15, detail: "Auth changes in 1 file" },
      { id: "tests", points: 15, detail: "test-to-source line ratio 0" },
    ]);
    expect(result.riskScore).toBe(100);
    expect(result.riskTier).toBe("critical");
    expect(result.splitRecommendations.map((r) => r.id)).toEqual(["ci", "lockfile", "migration", "auth", "area:core"]);
  });

  it("clamps the score at 100", () => {
    const many = Array.from({ length: 31 }, (_, i) => change(`src/mod${String(i).padStart(2, "0")}.ts`, 1));
    const result = scorePrRisk([...riskyPr, ...many]);
    expect(result.factors.find((f) => f.id === "files")).toEqual({ id: "files", points: 15, detail: "36 changed files" });
    expect(result.riskScore).toBe(100);
  });

  it("applies file-count steps at their boundaries", () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => change(`docs/page${i}.md`, 1));
    const filePoints = (n: number) => scorePrRisk(files(n)).factors.find((f) => f.id === "files")?.points ?? 0;
    expect([5, 6, 15, 16, 30, 31].map(filePoints)).toEqual([0, 5, 5, 10, 10, 15]);
  });

  it("applies size steps at their boundaries", () => {
    const sizePoints = (lines: number) =>
      scorePrRisk([change("docs/guide.md", lines)]).factors.find((f) => f.id === "size")?.points ?? 0;
    expect([50, 51, 200, 201, 400, 401, 800, 801].map(sizePoints)).toEqual([0, 10, 10, 20, 20, 30, 30, 40]);
  });

  it("grades the test ratio at its thresholds", () => {
    const testPoints = (testLines: number) =>
      scorePrRisk([change("src/a.ts", 100), change("src/a.test.ts", testLines)]).factors.find((f) => f.id === "tests")
        ?.points ?? 0;
    expect([0, 24, 25, 49, 50].map(testPoints)).toEqual([15, 10, 5, 5, 0]);
  });

  it("excludes lockfiles from the test-to-source ratio", () => {
    const result = scorePrRisk([change("yarn.lock", 500), change("src/a.ts", 10), change("src/a.test.ts", 10)]);
    expect(result.testToSourceRatio).toBe(1);
    expect(result.factors.some((f) => f.id === "tests")).toBe(false);
  });

  it("reports a null ratio and no test penalty when only tests or lockfiles change", () => {
    expect(scorePrRisk([change("tests/a.test.ts", 10)]).testToSourceRatio).toBeNull();
    const lockOnly = scorePrRisk([change("Cargo.lock", 10)]);
    expect(lockOnly.testToSourceRatio).toBeNull();
    expect(lockOnly.factors.map((f) => f.id)).toEqual(["lockfile"]);
  });

  it("returns a zeroed low-risk result for an empty PR", () => {
    expect(scorePrRisk([])).toEqual({
      riskScore: 0,
      riskTier: "low",
      totals: { files: 0, added: 0, deleted: 0, changedLines: 0 },
      surfaces: { ci: [], lockfile: [], migration: [], auth: [] },
      testToSourceRatio: null,
      factors: [],
      splitRecommendations: [],
    });
  });

  it("does not treat test files as sensitive surfaces", () => {
    const result = scorePrRisk([change("tests/migrations/001.test.ts", 5), change("src/auth/login.spec.ts", 5)]);
    expect(result.surfaces).toEqual({ ci: [], lockfile: [], migration: [], auth: [] });
  });

  it("assigns a file matching several surfaces to the first by precedence", () => {
    const result = scorePrRisk([change(".github/workflows/auth.yml", 1), change("migrations/002_auth_tokens.sql", 1)]);
    expect(result.surfaces).toEqual({
      ci: [".github/workflows/auth.yml"],
      lockfile: [],
      migration: ["migrations/002_auth_tokens.sql"],
      auth: [],
    });
  });

  it("normalises and merges duplicate paths", () => {
    const result = scorePrRisk([change("./src\\a.ts", 3, 1), change("src/a.ts", 2, 4)]);
    expect(result.totals).toEqual({ files: 1, added: 5, deleted: 5, changedLines: 10 });
  });

  it("does not mutate its input", () => {
    const input = [change("src/a.ts", 1), change("src/a.ts", 2)];
    const snapshot = structuredClone(input);
    scorePrRisk(input);
    expect(input).toEqual(snapshot);
  });

  it("is deterministic regardless of input order", () => {
    expect(scorePrRisk([...riskyPr].reverse())).toEqual(scorePrRisk(riskyPr));
  });

  it("rejects invalid line counts and empty paths", () => {
    expect(() => scorePrRisk([change("src/a.ts", -1)])).toThrow(
      "Invalid added count for src/a.ts: expected a non-negative integer, got -1",
    );
    expect(() => scorePrRisk([change("src/a.ts", 1, 1.5)])).toThrow("Invalid deleted count for src/a.ts");
    expect(() => scorePrRisk([change("src/a.ts", Number.NaN)])).toThrow("Invalid added count");
    expect(() => scorePrRisk([change("  ", 1)])).toThrow("Invalid file change: path is empty");
  });
});

describe("recommendPrSplits", () => {
  it("isolates each sensitive surface and keeps small ordinary code together", () => {
    expect(recommendPrSplits(riskyPr)).toEqual([
      { id: "ci", title: "CI workflow changes", files: [".github/workflows/ci.yml"], changedLines: 6 },
      { id: "lockfile", title: "Dependency lockfile updates", files: ["package-lock.json"], changedLines: 500 },
      { id: "migration", title: "Database migrations", files: ["db/migrations/001_users.sql"], changedLines: 40 },
      { id: "auth", title: "Auth changes", files: ["src/auth/session.ts"], changedLines: 150 },
      { id: "area:core", title: "Core changes", files: ["src/api/users.ts"], changedLines: 250 },
    ]);
  });

  it("splits oversized ordinary code by area, keeping tests with their area", () => {
    const files = [
      change("src/search/index.ts", 50),
      change("README.md", 5),
      change("tests/billing/a.test.ts", 20),
      change("src/billing/b.ts", 10),
      change("src/billing/a.ts", 80),
    ];
    expect(recommendPrSplits(files, { maxLinesPerPr: 100 })).toEqual([
      { id: "area:(root)", title: "Changes in (root)", files: ["README.md"], changedLines: 5 },
      {
        id: "area:billing",
        title: "Changes in billing",
        files: ["src/billing/a.ts", "src/billing/b.ts", "tests/billing/a.test.ts"],
        changedLines: 110,
      },
      { id: "area:search", title: "Changes in search", files: ["src/search/index.ts"], changedLines: 50 },
    ]);
  });

  it("keeps ordinary code together when it fits the line budget exactly", () => {
    const files = [change("src/a/x.ts", 60), change("src/b/y.ts", 40)];
    expect(recommendPrSplits(files, { maxLinesPerPr: 100 })).toEqual([]);
    expect(recommendPrSplits(files, { maxLinesPerPr: 99 }).map((r) => r.id)).toEqual(["area:a", "area:b"]);
  });

  it("uses the default 400-line budget", () => {
    expect(recommendPrSplits([change("src/a/x.ts", 200), change("src/b/y.ts", 200)])).toEqual([]);
    expect(recommendPrSplits([change("src/a/x.ts", 200), change("src/b/y.ts", 201)])).toHaveLength(2);
  });

  it("returns no splits for a single group", () => {
    expect(recommendPrSplits([])).toEqual([]);
    expect(recommendPrSplits([change("src/auth/login.ts", 900)])).toEqual([]);
    expect(recommendPrSplits([change("src/big.ts", 900)], { maxLinesPerPr: 10 })).toEqual([]);
  });

  it("separates a sensitive surface from otherwise small changes", () => {
    expect(recommendPrSplits([change("src/a.ts", 5), change("pnpm-lock.yaml", 5)]).map((r) => r.id)).toEqual([
      "lockfile",
      "area:core",
    ]);
  });
});

describe("surface detection", () => {
  it("recognises lockfiles case-insensitively in any directory", () => {
    for (const path of ["package-lock.json", "web/yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "go.sum", "api/Gemfile.lock"]) {
      expect(isLockfilePath(path), path).toBe(true);
    }
    for (const path of ["package.json", "src/lock.ts", "Cargo.toml"]) {
      expect(isLockfilePath(path), path).toBe(false);
    }
  });

  it("recognises CI workflow files", () => {
    for (const path of [".github/workflows/ci.yml", ".gitlab-ci.yml", ".circleci/config.yml", "Jenkinsfile", "./azure-pipelines.yml"]) {
      expect(isCiWorkflowPath(path), path).toBe(true);
    }
    for (const path of [".github/CODEOWNERS", "docs/.gitlab-ci.yml", "src/workflows/run.ts"]) {
      expect(isCiWorkflowPath(path), path).toBe(false);
    }
  });
});
