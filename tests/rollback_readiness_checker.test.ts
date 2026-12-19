import { describe, expect, it } from "vitest";
import {
  DEFAULT_FEATURE_FLAG_MIN_ADDED_LINES,
  checkRollbackReadiness,
} from "../src/rollback_readiness_checker.js";

/** Builds a git diff for one file from removed and added content lines. */
function fileDiff(
  path: string,
  removed: readonly string[],
  added: readonly string[],
  kind: "modified" | "added" | "deleted" = "modified",
): string {
  const header = [`diff --git a/${path} b/${path}`];
  if (kind === "added") header.push("new file mode 100644");
  if (kind === "deleted") header.push("deleted file mode 100644");
  header.push(kind === "added" ? "--- /dev/null" : `--- a/${path}`);
  header.push(kind === "deleted" ? "+++ /dev/null" : `+++ b/${path}`);
  const oldStart = removed.length === 0 ? 0 : 1;
  const newStart = added.length === 0 ? 0 : 1;
  header.push(`@@ -${oldStart},${removed.length} +${newStart},${added.length} @@`);
  return [...header, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n") + "\n";
}

describe("checkRollbackReadiness: happy paths", () => {
  it("reports an empty diff as ready", () => {
    const report = checkRollbackReadiness("");
    expect(report).toEqual({
      verdict: "ready",
      reversible: true,
      blockers: [],
      filesChecked: 0,
      summary: "Rollback ready: no blocking changes in 0 files.",
    });
  });

  it("accepts a small additive source change", () => {
    const diff = fileDiff("src/util.ts", [], ["export function add(a: number, b: number) {", "  return a + b;", "}"]);
    const report = checkRollbackReadiness(diff);
    expect(report.verdict).toBe("ready");
    expect(report.filesChecked).toBe(1);
    expect(report.summary).toBe("Rollback ready: no blocking changes in 1 file.");
  });

  it("accepts a schema change paired with a new versioned migration", () => {
    const diff =
      fileDiff("prisma/schema.prisma", [], ["  nickname String?"]) +
      fileDiff("db/migrations/20240101_add_nickname.sql", [], ["ALTER TABLE users ADD COLUMN nickname text;"], "added");
    expect(checkRollbackReadiness(diff).blockers).toEqual([]);
  });

  it("allows drops inside down/rollback scripts", () => {
    const diff = fileDiff("db/migrations/0002_users.down.sql", [], ["DROP TABLE users;"], "added");
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });

  it("treats moved exports as kept rather than removed", () => {
    const diff =
      fileDiff("src/a.ts", ["export function parse(input: string) {}"], []) +
      fileDiff("src/b.ts", [], ["export function parse(input: string) {}"]);
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });

  it("accepts a large change that references a feature flag", () => {
    const body = Array.from({ length: 60 }, (_, i) => `  const v${i} = ${i};`);
    const diff = fileDiff("src/feature.ts", [], ["if (featureFlags.newCheckout) {", ...body, "}"]);
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });
});

describe("checkRollbackReadiness: destructive DB drops", () => {
  it("flags SQL drops with the post-change line number", () => {
    const diff = fileDiff("db/migrations/0003_cleanup.sql", [], ["-- remove legacy", "DROP TABLE legacy_users;", "alter table orders drop column note;"], "added");
    const report = checkRollbackReadiness(diff);
    expect(report.verdict).toBe("blocked");
    expect(report.reversible).toBe(false);
    expect(report.blockers.map((b) => [b.code, b.file, b.line])).toEqual([
      ["destructive-db-drop", "db/migrations/0003_cleanup.sql", 2],
      ["destructive-db-drop", "db/migrations/0003_cleanup.sql", 3],
    ]);
    expect(report.blockers[0].message).toContain('"DROP TABLE"');
  });

  it("flags TRUNCATE and ORM drop helpers", () => {
    const diff = fileDiff("db/migrate/20240101_purge.rb", [], ["    remove_column :users, :age", '    execute "TRUNCATE TABLE sessions"'], "added");
    const codes = checkRollbackReadiness(diff).blockers.map((b) => b.code);
    expect(codes).toEqual(["destructive-db-drop", "destructive-db-drop"]);
  });

  it("ignores SQL comments, removed drops, lower-case truncate calls and test files", () => {
    const diff =
      fileDiff("db/migrations/0004_x.sql", ["DROP TABLE old;"], ["-- DROP TABLE users;"], "added") +
      fileDiff("src/text.ts", [], ["const s = truncate text;"]) +
      fileDiff("tests/db.test.ts", [], ['db.exec("DROP TABLE tmp");']);
    expect(checkRollbackReadiness(diff).blockers.filter((b) => b.code === "destructive-db-drop")).toEqual([]);
  });
});

describe("checkRollbackReadiness: irreversible API removals", () => {
  it("flags removed exports and HTTP routes with pre-change line numbers", () => {
    const diff = fileDiff(
      "src/api.ts",
      ["export async function getUser(id: string) {}", "const internal = 1;", 'router.delete("/users/:id", handler);'],
      [],
    );
    const report = checkRollbackReadiness(diff);
    expect(report.blockers).toEqual([
      {
        code: "irreversible-api-removal",
        file: "src/api.ts",
        line: 1,
        message: 'Removes exported symbol "getUser"; clients built against it break and cannot be rolled forward safely.',
      },
      {
        code: "irreversible-api-removal",
        file: "src/api.ts",
        line: 3,
        message: "Removes HTTP route DELETE /users/:id; clients built against it break and cannot be rolled forward safely.",
      },
    ]);
  });

  it("flags every export of a deleted file", () => {
    const diff = fileDiff("src/legacy.ts", ["export const A = 1;", "export interface B {}"], [], "deleted");
    const report = checkRollbackReadiness(diff);
    expect(report.blockers.map((b) => [b.file, b.line])).toEqual([
      ["src/legacy.ts", 1],
      ["src/legacy.ts", 2],
    ]);
  });

  it("ignores removed exports in test files and non-exported code", () => {
    const diff =
      fileDiff("tests/helpers.test.ts", ["export function helper() {}"], []) +
      fileDiff("src/x.ts", ["function local() {}"], []);
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });
});

describe("checkRollbackReadiness: missing feature flags", () => {
  const bigChange = Array.from({ length: DEFAULT_FEATURE_FLAG_MIN_ADDED_LINES }, (_, i) => `const x${i} = ${i};`);

  it("blocks large unflagged source changes at the default threshold", () => {
    const report = checkRollbackReadiness(fileDiff("src/checkout.ts", [], bigChange));
    expect(report.blockers).toEqual([
      {
        code: "missing-feature-flag",
        file: null,
        line: null,
        message: `Adds ${DEFAULT_FEATURE_FLAG_MIN_ADDED_LINES} source lines without referencing a feature flag; gate the change so it can be switched off without a redeploy.`,
      },
    ]);
  });

  it("stays below the threshold by one line", () => {
    const diff = fileDiff("src/checkout.ts", [], bigChange.slice(1));
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });

  it("honours a custom threshold and Infinity to disable", () => {
    const diff = fileDiff("src/a.ts", [], ["const a = 1;", "const b = 2;"]);
    expect(checkRollbackReadiness(diff, { featureFlagMinAddedLines: 2 }).verdict).toBe("blocked");
    expect(checkRollbackReadiness(fileDiff("src/checkout.ts", [], bigChange), { featureFlagMinAddedLines: Infinity }).verdict).toBe("ready");
  });

  it("does not count test, docs or migration lines", () => {
    const diff =
      fileDiff("tests/checkout.test.ts", [], bigChange) +
      fileDiff("docs/guide.md", [], bigChange) +
      fileDiff("db/migrations/0005_seed.py", [], bigChange, "added");
    expect(checkRollbackReadiness(diff).verdict).toBe("ready");
  });

  it("recognises common flag styles", () => {
    for (const flag of ["if (isEnabled('x')) {}", "if (process.env.FF_NEW_UI) {}", "flags.newUi && run();", "useFeatureToggle('a');"]) {
      const diff = fileDiff("src/ui.ts", [], [flag, ...bigChange]);
      expect(checkRollbackReadiness(diff).verdict, flag).toBe("ready");
    }
  });
});

describe("checkRollbackReadiness: unversioned schema changes", () => {
  it("blocks schema definition edits without a new migration", () => {
    const report = checkRollbackReadiness(fileDiff("db/schema.rb", ["  t.string :name"], ["  t.string :full_name"]));
    expect(report.blockers).toEqual([
      {
        code: "unversioned-schema-change",
        file: "db/schema.rb",
        line: null,
        message: "Changes a schema definition without adding a versioned migration.",
      },
    ]);
  });

  it("blocks ad-hoc SQL files outside migrations", () => {
    const report = checkRollbackReadiness(fileDiff("sql/setup.sql", [], ["CREATE TABLE t (id int);"]));
    expect(report.blockers.map((b) => b.code)).toEqual(["unversioned-schema-change"]);
  });

  it("blocks edits to an already-applied versioned migration", () => {
    const report = checkRollbackReadiness(fileDiff("db/migrations/V2__users.sql", ["id int"], ["id bigint"]));
    expect(report.blockers[0].message).toBe(
      "Edits an existing versioned migration; add a new migration instead so environments stay in sync.",
    );
  });

  it("does not accept a modified migration as the versioned companion", () => {
    const diff =
      fileDiff("schema.sql", [], ["CREATE INDEX i ON t (c);"]) +
      fileDiff("migrations/V1__init.sql", ["a"], ["b"]);
    expect(checkRollbackReadiness(diff).blockers.map((b) => b.file)).toEqual(["migrations/V1__init.sql", "schema.sql"]);
  });
});

describe("checkRollbackReadiness: parsing and determinism", () => {
  it("orders blockers by file (PR-wide first), line (file-level first) and code, and summarises codes", () => {
    const many = Array.from({ length: 50 }, (_, i) => `const y${i} = ${i};`);
    const diff =
      fileDiff("src/z.ts", ["export const gone = 1;"], many) +
      fileDiff("db/schema.sql", [], ["DROP TABLE t;"]);
    const report = checkRollbackReadiness(diff);
    expect(report.blockers.map((b) => [b.code, b.file])).toEqual([
      ["missing-feature-flag", null],
      ["unversioned-schema-change", "db/schema.sql"],
      ["destructive-db-drop", "db/schema.sql"],
      ["irreversible-api-removal", "src/z.ts"],
    ]);
    expect(report.summary).toBe(
      "Rollback blocked: 4 blocking reasons (destructive-db-drop, irreversible-api-removal, missing-feature-flag, unversioned-schema-change).",
    );
  });

  it("is independent of file order in the diff", () => {
    const a = fileDiff("src/a.ts", ["export const a = 1;"], []);
    const b = fileDiff("db/migrations/0001_x.sql", [], ["DROP TABLE x;"], "added");
    expect(checkRollbackReadiness(a + b)).toEqual(checkRollbackReadiness(b + a));
  });

  it("handles CRLF input, context lines and multiple hunks", () => {
    const diff = [
      "diff --git a/src/api.ts b/src/api.ts",
      "--- a/src/api.ts",
      "+++ b/src/api.ts",
      "@@ -1,2 +1,2 @@",
      " import x from './x';",
      "-export const old = 1;",
      "+const old = 1;",
      "@@ -10,1 +10,1 @@",
      "-export function second() {}",
      "+function second() {}",
      "",
    ].join("\r\n");
    expect(checkRollbackReadiness(diff).blockers.map((b) => b.line)).toEqual([2, 10]);
  });

  it("does not mistake hunk content starting with --- or +++ for file headers", () => {
    const diff = [
      "--- a/docs/notes.md",
      "+++ b/docs/notes.md",
      "@@ -1,1 +1,1 @@",
      "--- DROP TABLE kept;",
      "+++ note",
      "",
    ].join("\n");
    const report = checkRollbackReadiness(diff);
    expect(report.filesChecked).toBe(1);
    expect(report.verdict).toBe("ready");
  });

  it("supports plain diff -u output with timestamps", () => {
    const diff = [
      "--- a/src/routes.js\t2024-01-01 00:00:00",
      "+++ b/src/routes.js\t2024-01-02 00:00:00",
      "@@ -1 +1 @@",
      "-app.get('/health', ok);",
      "+app.get('/healthz', ok);",
      "",
    ].join("\n");
    const report = checkRollbackReadiness(diff);
    expect(report.blockers.map((b) => [b.file, b.message])).toEqual([
      ["src/routes.js", "Removes HTTP route GET /health; clients built against it break and cannot be rolled forward safely."],
    ]);
  });

  it("uses the new path for renamed files", () => {
    const diff = [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 90%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "@@ -1 +1 @@",
      "-export const renamedAway = 1;",
      "+export const kept = 1;",
      "",
    ].join("\n");
    expect(checkRollbackReadiness(diff).blockers.map((b) => b.file)).toEqual(["src/new.ts"]);
  });

  it("ignores garbage input without throwing", () => {
    expect(checkRollbackReadiness("not a diff\n+DROP TABLE x;\n").verdict).toBe("ready");
  });
});
