import { describe, expect, it } from "vitest";
import { buildBlameMatrix, UNOWNED_TEAM } from "../src/blame_matrix.js";
import type { ChangedFile, FailureInput } from "../src/correlate.js";
import { parseCodeowners } from "../src/owners.js";

const rules = parseCodeowners(
  ["* @org/core", "src/api/ @org/api", "src/ui/** @org/web @org/design", "docs/"].join("\n"),
);

const changed: ChangedFile[] = [
  { path: "src/api/users.ts" },
  { path: "src/ui/button.tsx" },
  { path: "README.md" },
  { path: "docs/guide.md" },
];

const failures: FailureInput[] = [
  { id: "users renders", file: "src/api/users.test.ts", message: "boom" },
  { id: "button click", file: "src/ui/button.tsx", message: "fail" },
  { id: "lint", message: "no file" },
  { id: "db migrate", file: "db/migrate.test.ts", message: "timeout" },
];

describe("buildBlameMatrix", () => {
  it("builds sorted axes for failures, files and teams", () => {
    const matrix = buildBlameMatrix(failures, changed, rules);
    expect(matrix.failureIds).toEqual(["button click", "db migrate", "lint", "users renders"]);
    expect(matrix.files).toEqual([
      "README.md",
      "docs/guide.md",
      "src/api/users.ts",
      "src/ui/button.tsx",
    ]);
    expect(matrix.teams).toEqual([UNOWNED_TEAM, "@org/api", "@org/core", "@org/design", "@org/web"]);
  });

  it("correlates each failure with changed files and their owning teams", () => {
    const matrix = buildBlameMatrix(failures, changed, rules);
    expect(matrix.rows).toEqual([
      {
        failureId: "button click",
        cells: [
          {
            file: "src/ui/button.tsx",
            relation: "direct",
            score: 1,
            teams: ["@org/design", "@org/web"],
          },
        ],
        teams: ["@org/design", "@org/web"],
        score: 1,
      },
      {
        failureId: "users renders",
        cells: [
          {
            file: "src/api/users.ts",
            relation: "test_counterpart",
            score: 0.85,
            teams: ["@org/api"],
          },
        ],
        teams: ["@org/api"],
        score: 0.85,
      },
      { failureId: "db migrate", cells: [], teams: [], score: 0 },
      { failureId: "lint", cells: [], teams: [], score: 0 },
    ]);
    expect(matrix.unattributed).toEqual(["db migrate", "lint"]);
  });

  it("aggregates blame per team, most implicated first", () => {
    const matrix = buildBlameMatrix(failures, changed, rules);
    expect(matrix.teamBlame).toEqual([
      { team: "@org/design", failureIds: ["button click"], files: ["src/ui/button.tsx"], maxScore: 1 },
      { team: "@org/web", failureIds: ["button click"], files: ["src/ui/button.tsx"], maxScore: 1 },
      { team: "@org/api", failureIds: ["users renders"], files: ["src/api/users.ts"], maxScore: 0.85 },
    ]);
  });

  it("ranks teams by number of blamed failures before score", () => {
    const matrix = buildBlameMatrix(
      [
        { id: "a", file: "lib/x.ts", message: "" },
        { id: "b", file: "lib/y.ts", message: "" },
        { id: "c", file: "app/main.ts", message: "" },
      ],
      [{ path: "lib/x.ts" }, { path: "lib/z.ts" }, { path: "app/main.ts" }],
      parseCodeowners("lib/ @org/lib\napp/ @org/app"),
    );
    expect(matrix.teamBlame.map((entry) => [entry.team, entry.failureIds])).toEqual([
      ["@org/lib", ["a", "b"]],
      ["@org/app", ["c"]],
    ]);
    const rowB = matrix.rows.find((row) => row.failureId === "b");
    expect(rowB?.cells.map((cell) => [cell.file, cell.relation])).toEqual([
      ["lib/x.ts", "same_directory"],
      ["lib/z.ts", "same_directory"],
    ]);
  });

  it("assigns files without a matching owner rule to the unowned team", () => {
    const matrix = buildBlameMatrix(
      [{ id: "t", file: "src/a.test.ts", message: "" }],
      [{ path: "src/a.ts" }],
    );
    expect(matrix.teams).toEqual([UNOWNED_TEAM]);
    expect(matrix.rows[0].teams).toEqual([UNOWNED_TEAM]);
    expect(matrix.teamBlame).toEqual([
      { team: UNOWNED_TEAM, failureIds: ["t"], files: ["src/a.ts"], maxScore: 0.85 },
    ]);
  });

  it("treats a rule with no owners as unowned", () => {
    const matrix = buildBlameMatrix(
      [{ id: "doc", file: "docs/guide.md", message: "" }],
      [{ path: "docs/guide.md" }],
      rules,
    );
    expect(matrix.rows[0].teams).toEqual([UNOWNED_TEAM]);
  });

  it("normalizes and deduplicates changed file paths", () => {
    const matrix = buildBlameMatrix(
      [{ id: "t", file: "./src\\api\\users.ts", message: "" }],
      [{ path: "./src/api/users.ts" }, { path: "src//api/users.ts" }, { path: "  " }],
      rules,
    );
    expect(matrix.files).toEqual(["src/api/users.ts"]);
    expect(matrix.rows[0].cells).toEqual([
      { file: "src/api/users.ts", relation: "direct", score: 1, teams: ["@org/api"] },
    ]);
  });

  it("returns an empty matrix for empty input", () => {
    expect(buildBlameMatrix([], [], rules)).toEqual({
      failureIds: [],
      files: [],
      teams: [],
      rows: [],
      teamBlame: [],
      unattributed: [],
    });
  });

  it("lists every failure as unattributed when nothing changed", () => {
    const matrix = buildBlameMatrix(failures, [], rules);
    expect(matrix.files).toEqual([]);
    expect(matrix.teamBlame).toEqual([]);
    expect(matrix.unattributed).toEqual(matrix.failureIds);
  });

  it("is independent of input ordering", () => {
    const forward = buildBlameMatrix(failures, changed, rules);
    const reversed = buildBlameMatrix([...failures].reverse(), [...changed].reverse(), rules);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("does not mutate its inputs", () => {
    const failuresCopy = structuredClone(failures);
    const changedCopy = structuredClone(changed);
    const rulesCopy = structuredClone(rules);
    buildBlameMatrix(failures, changed, rules);
    expect(failures).toEqual(failuresCopy);
    expect(changed).toEqual(changedCopy);
    expect(rules).toEqual(rulesCopy);
  });
});
