import { describe, expect, it } from "vitest";
import { evaluateMigrationSafety } from "../src/migration_safety_gate.js";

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

const added = (path: string, lines: readonly string[]): string => fileDiff(path, [], lines, "added");

const SAFE_ALEMBIC = [
  'revision = "a1b2c3"',
  "",
  "def upgrade():",
  '    op.add_column("users", sa.Column("bio", sa.Text(), nullable=True))',
  "",
  "def downgrade():",
  '    op.drop_column("users", "bio")',
];

function rules(diff: string, options = {}): string[] {
  return evaluateMigrationSafety(diff, options).findings.map((f) => `${f.code}:${f.rule}:${f.file}:${f.line}`);
}

describe("evaluateMigrationSafety: happy paths", () => {
  it("passes an empty diff", () => {
    expect(evaluateMigrationSafety("")).toEqual({
      verdict: "pass",
      blocking: false,
      findings: [],
      migrationFiles: [],
      summary: "Migration gate passed: no blocking findings in 0 migration files.",
    });
  });

  it("ignores non-migration files, even SQL with locking DDL", () => {
    const diff =
      fileDiff("src/app.ts", ["const a = 1;"], ["const a = 2;"]) +
      fileDiff("scripts/report.sql", [], ["CREATE INDEX idx ON t (a);"]);
    const report = evaluateMigrationSafety(diff);
    expect(report.verdict).toBe("pass");
    expect(report.migrationFiles).toEqual([]);
  });

  it("passes a paired up/down SQL migration with concurrent index", () => {
    const diff =
      added("db/migrations/0002_users_email.up.sql", ["CREATE INDEX CONCURRENTLY idx_users_email ON users (email);"]) +
      added("db/migrations/0002_users_email.down.sql", ["DROP INDEX CONCURRENTLY idx_users_email;"]);
    const report = evaluateMigrationSafety(diff);
    expect(report.findings).toEqual([]);
    expect(report.migrationFiles).toEqual([
      "db/migrations/0002_users_email.down.sql",
      "db/migrations/0002_users_email.up.sql",
    ]);
    expect(report.summary).toBe("Migration gate passed: no blocking findings in 2 migration files.");
  });

  it("accepts goose, sql-migrate and dbmate in-file down sections", () => {
    for (const marker of ["-- +goose Down", "-- +migrate Down", "-- migrate:down"]) {
      const diff = added("migrations/20240101_add_bio.sql", [
        "-- +goose Up",
        "ALTER TABLE users ADD COLUMN bio text;",
        marker,
        "ALTER TABLE users DROP COLUMN bio;",
      ]);
      expect(rules(diff)).toEqual([]);
    }
  });

  it("pairs Flyway versioned and undo migrations", () => {
    const diff =
      added("sql/V3__add_bio.sql", ["ALTER TABLE users ADD COLUMN bio text;"]) +
      added("sql/U3__add_bio.sql", ["ALTER TABLE users DROP COLUMN bio;"]);
    expect(rules(diff)).toEqual([]);
  });

  it("pairs diesel-style up.sql and down.sql in a migration directory", () => {
    const diff =
      added("migrations/2024-01-01-000000_create_posts/up.sql", ["CREATE TABLE posts (id int);"]) +
      added("migrations/2024-01-01-000000_create_posts/down.sql", ["DROP TABLE posts;"]);
    expect(rules(diff)).toEqual([]);
  });

  it("passes a Prisma migration shipped with down.sql", () => {
    const diff =
      added("prisma/migrations/20240101_init/migration.sql", ['CREATE TABLE "User" ("id" SERIAL PRIMARY KEY);']) +
      added("prisma/migrations/20240101_init/down.sql", ['DROP TABLE "User";']);
    expect(rules(diff)).toEqual([]);
  });

  it("passes an Alembic revision with a real downgrade", () => {
    expect(rules(added("alembic/versions/a1b2c3_add_bio.py", SAFE_ALEMBIC))).toEqual([]);
  });

  it("passes concurrent Alembic index operations", () => {
    const diff = added("migrations/versions/b2_idx.py", [
      "def upgrade():",
      "    op.create_index(",
      '        "ix_users_email", "users", ["email"],',
      "        postgresql_concurrently=True,",
      "    )",
      "",
      "def downgrade():",
      '    op.drop_index("ix_users_email", postgresql_concurrently=True)',
    ]);
    expect(rules(diff)).toEqual([]);
  });

  it("lets Flyway repeatable migrations be edited", () => {
    const diff = fileDiff("db/migration/R__views.sql", ["CREATE VIEW v AS SELECT 1;"], ["CREATE VIEW v AS SELECT 2;"]);
    expect(rules(diff)).toEqual([]);
  });
});

describe("evaluateMigrationSafety: locking DDL", () => {
  const sqlCases: Array<[string, string]> = [
    ["CREATE INDEX idx ON users (email);", "create-index-blocking"],
    ["CREATE UNIQUE INDEX idx ON users (email);", "create-index-blocking"],
    ["DROP INDEX idx;", "drop-index-blocking"],
    ["REINDEX TABLE users;", "reindex-blocking"],
    ["ALTER TABLE users ALTER COLUMN age TYPE bigint;", "column-type-change"],
    ['ALTER TABLE "User" ALTER COLUMN "name" SET DATA TYPE TEXT;', "column-type-change"],
    ["ALTER TABLE users MODIFY COLUMN age bigint;", "column-type-change"],
    ["ALTER TABLE users ALTER COLUMN email SET NOT NULL;", "set-not-null"],
    ["ALTER TABLE posts ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id);", "validated-constraint"],
    ["ALTER TABLE users ADD CHECK (age > 0);", "validated-constraint"],
    ["ALTER TABLE users ADD CONSTRAINT uq UNIQUE (email);", "unique-constraint-without-index"],
    ["ALTER TABLE users ADD PRIMARY KEY (id);", "unique-constraint-without-index"],
    ["VACUUM FULL users;", "table-rewrite"],
    ["CLUSTER users USING idx;", "table-rewrite"],
    ["LOCK TABLE users IN ACCESS EXCLUSIVE MODE;", "explicit-table-lock"],
  ];

  for (const [statement, rule] of sqlCases) {
    it(`flags ${rule}: ${statement}`, () => {
      const diff =
        added("migrations/0005_change.up.sql", [statement]) + added("migrations/0005_change.down.sql", ["SELECT 1;"]);
      expect(rules(diff)).toEqual([`locking-ddl:${rule}:migrations/0005_change.up.sql:1`]);
    });
  }

  it("accepts the lock-free variants", () => {
    const diff =
      added("migrations/0006_safe.up.sql", [
        "ALTER TABLE posts ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID;",
        "ALTER TABLE posts VALIDATE CONSTRAINT fk;",
        "ALTER TABLE users ADD CONSTRAINT uq UNIQUE USING INDEX idx_users_email;",
        "REINDEX INDEX CONCURRENTLY idx_users_email;",
      ]) + added("migrations/0006_safe.down.sql", ["SELECT 1;"]);
    expect(rules(diff)).toEqual([]);
  });

  it("reports multi-line statements at their first line and skips SQL comments", () => {
    const diff =
      added("migrations/0007_idx.up.sql", [
        "-- CREATE INDEX idx_old ON users (name);",
        "CREATE INDEX idx_users_email",
        "  ON users (email);",
        "ALTER TABLE users ADD COLUMN bio text; CREATE INDEX idx_bio ON users (bio);",
      ]) + added("migrations/0007_idx.down.sql", ["SELECT 1;"]);
    expect(rules(diff)).toEqual([
      "locking-ddl:create-index-blocking:migrations/0007_idx.up.sql:2",
      "locking-ddl:create-index-blocking:migrations/0007_idx.up.sql:4",
    ]);
  });

  it("only scans added lines and reports post-change line numbers", () => {
    const diff = [
      "diff --git a/migrations/0001_init.sql b/migrations/0001_init.sql",
      "--- a/migrations/0001_init.sql",
      "+++ b/migrations/0001_init.sql",
      "@@ -10,2 +10,3 @@",
      " CREATE INDEX idx_existing ON users (a);",
      "-SELECT 1;",
      "+CREATE INDEX idx_new ON users (b);",
      "+SELECT 2;",
      "",
    ].join("\n");
    expect(rules(diff, { mergedMigrations: [] })).toEqual([
      "locking-ddl:create-index-blocking:migrations/0001_init.sql:11",
    ]);
  });

  it("flags Prisma-generated locking SQL", () => {
    const diff =
      added("prisma/migrations/20240202_idx/migration.sql", ['CREATE INDEX "Post_authorId_idx" ON "Post"("authorId");']) +
      added("prisma/migrations/20240202_idx/down.sql", ['DROP INDEX "Post_authorId_idx";']);
    const report = evaluateMigrationSafety(diff);
    expect(report.findings.map((f) => [f.framework, f.rule, f.file])).toEqual([
      ["prisma", "drop-index-blocking", "prisma/migrations/20240202_idx/down.sql"],
      ["prisma", "create-index-blocking", "prisma/migrations/20240202_idx/migration.sql"],
    ]);
  });

  it("flags Alembic operations and raw SQL in op.execute", () => {
    const diff = added("alembic/versions/c3_lock.py", [
      "def upgrade():",
      '    op.create_index("ix_a", "users", ["a"])',
      '    op.alter_column("users", "age", type_=sa.BigInteger())',
      "    op.alter_column(",
      '        "users", "email",',
      "        nullable=False,",
      "    )",
      '    op.create_foreign_key("fk", "posts", "users", ["user_id"], ["id"])',
      '    op.create_unique_constraint("uq", "users", ["email"])',
      '    op.execute("CREATE INDEX ix_b ON users (b)")',
      '    # op.create_index("ix_c", "users", ["c"])',
      "",
      "def downgrade():",
      '    op.drop_index("ix_a")',
    ]);
    expect(rules(diff)).toEqual([
      "locking-ddl:create-index-blocking:alembic/versions/c3_lock.py:2",
      "locking-ddl:column-type-change:alembic/versions/c3_lock.py:3",
      "locking-ddl:set-not-null:alembic/versions/c3_lock.py:4",
      "locking-ddl:validated-constraint:alembic/versions/c3_lock.py:8",
      "locking-ddl:unique-constraint-without-index:alembic/versions/c3_lock.py:9",
      "locking-ddl:create-index-blocking:alembic/versions/c3_lock.py:10",
      "locking-ddl:drop-index-blocking:alembic/versions/c3_lock.py:14",
    ]);
  });
});

describe("evaluateMigrationSafety: missing rollback", () => {
  it("flags a lone SQL up migration", () => {
    const report = evaluateMigrationSafety(added("migrations/0003_bio.up.sql", ["ALTER TABLE users ADD COLUMN bio text;"]));
    expect(report.verdict).toBe("block");
    expect(report.blocking).toBe(true);
    expect(report.findings).toEqual([
      {
        code: "missing-rollback",
        rule: "missing-rollback",
        severity: "blocking",
        framework: "sql",
        file: "migrations/0003_bio.up.sql",
        line: null,
        message: "New SQL migration has no down section or matching down/rollback script.",
      },
    ]);
    expect(report.summary).toBe("Migration gate blocked: 1 blocking finding (missing-rollback) in 1 migration file.");
  });

  it("does not pair a down script for a different migration or directory", () => {
    const diff =
      added("migrations/0003_bio.up.sql", ["ALTER TABLE users ADD COLUMN bio text;"]) +
      added("migrations/0004_other.down.sql", ["SELECT 1;"]) +
      added("other/migrations/0003_bio.down.sql", ["SELECT 1;"]);
    expect(rules(diff)).toEqual(["missing-rollback:missing-rollback:migrations/0003_bio.up.sql:null"]);
  });

  it("requires statements after an in-file down marker", () => {
    const diff = added("migrations/20240101_bio.sql", [
      "-- +goose Up",
      "ALTER TABLE users ADD COLUMN bio text;",
      "-- +goose Down",
      "-- nothing to undo",
    ]);
    expect(rules(diff)).toEqual(["missing-rollback:missing-rollback:migrations/20240101_bio.sql:null"]);
  });

  it("flags a Prisma migration without down.sql", () => {
    const report = evaluateMigrationSafety(added("prisma/migrations/20240101_init/migration.sql", ['CREATE TABLE "User" ("id" int);']));
    expect(report.findings.map((f) => [f.code, f.framework])).toEqual([["missing-rollback", "prisma"]]);
  });

  const trivialDowngrades: Array<[string, string[]]> = [
    ["no downgrade", []],
    ["pass", ["def downgrade():", "    pass"]],
    ["ellipsis", ["def downgrade() -> None:", "    ..."]],
    ["docstring and comment", ["def downgrade():", '    """Irreversible."""', "    # nothing", "    pass"]],
    ["NotImplementedError", ["def downgrade():", '    raise NotImplementedError("one way")']],
  ];
  for (const [name, downgrade] of trivialDowngrades) {
    it(`flags an Alembic revision with ${name}`, () => {
      const diff = added("alembic/versions/d4_bio.py", [
        "def upgrade():",
        '    op.add_column("users", sa.Column("bio", sa.Text()))',
        "",
        ...downgrade,
      ]);
      expect(rules(diff)).toEqual(["missing-rollback:missing-rollback:alembic/versions/d4_bio.py:null"]);
    });
  }

  it("does not treat a later top-level function as the downgrade body", () => {
    const diff = added("alembic/versions/e5_bio.py", [
      "def upgrade():",
      '    op.add_column("users", sa.Column("bio", sa.Text()))',
      "",
      "def downgrade():",
      "    pass",
      "",
      "def helper():",
      "    return 1",
    ]);
    expect(rules(diff)).toEqual(["missing-rollback:missing-rollback:alembic/versions/e5_bio.py:null"]);
  });

  it("does not require a rollback for a rollback script itself", () => {
    const diff = added("migrations/0009_x.down.sql", ["SELECT 1;"]);
    expect(rules(diff)).toEqual([]);
  });

  it("ignores Alembic env.py and Django-style migrations", () => {
    const diff =
      added("alembic/env.py", ["config = context.config"]) +
      added("alembic/versions/__init__.py", [""]) +
      added("app/migrations/0001_initial.py", ["operations = []"]);
    expect(evaluateMigrationSafety(diff).migrationFiles).toEqual([]);
  });
});

describe("evaluateMigrationSafety: immutable migrations", () => {
  it("flags edits, deletions and renames of merged migrations", () => {
    const rename = [
      "diff --git a/migrations/0002_b.sql b/migrations/0002_b_renamed.sql",
      "similarity index 100%",
      "rename from migrations/0002_b.sql",
      "rename to migrations/0002_b_renamed.sql",
      "",
    ].join("\n");
    const diff =
      fileDiff("migrations/0001_a.sql", ["ALTER TABLE t ADD COLUMN a int;"], ["ALTER TABLE t ADD COLUMN a bigint;"]) +
      rename +
      fileDiff("alembic/versions/f6_old.py", SAFE_ALEMBIC, [], "deleted");
    const report = evaluateMigrationSafety(diff);
    expect(report.findings.map((f) => [f.file, f.message])).toEqual([
      [
        "alembic/versions/f6_old.py",
        "Deletes a merged migration; environments that already applied it will drift. Add a new migration instead.",
      ],
      [
        "migrations/0001_a.sql",
        "Edits a merged migration; environments that already applied it will drift. Add a new migration instead.",
      ],
      [
        "migrations/0002_b.sql",
        "Renames (to migrations/0002_b_renamed.sql) a merged migration; environments that already applied it will drift. Add a new migration instead.",
      ],
    ]);
    expect(report.findings.every((f) => f.code === "immutable-migration-edited" && f.severity === "blocking")).toBe(true);
  });

  it("limits immutability to mergedMigrations when provided", () => {
    const diff =
      fileDiff("migrations/0001_a.sql", ["SELECT 1;"], ["SELECT 2;"]) +
      fileDiff("migrations/0010_branch_only.sql", ["SELECT 1;"], ["SELECT 2;"]);
    expect(rules(diff, { mergedMigrations: ["migrations/0001_a.sql"] })).toEqual([
      "immutable-migration-edited:immutable-migration-edited:migrations/0001_a.sql:null",
    ]);
  });

  it("parses plain diff -u output without git headers", () => {
    const diff = [
      "--- migrations/0001_a.sql\t2024-01-01 00:00:00",
      "+++ migrations/0001_a.sql\t2024-01-02 00:00:00",
      "@@ -1 +1 @@",
      "-SELECT 1;",
      "+SELECT 2;",
      "",
    ].join("\n");
    expect(rules(diff)).toEqual(["immutable-migration-edited:immutable-migration-edited:migrations/0001_a.sql:null"]);
  });
});

describe("evaluateMigrationSafety: determinism", () => {
  it("sorts findings by file, file-level first, then line, and is order independent", () => {
    const parts = [
      added("migrations/b.up.sql", ["CREATE INDEX i ON t (a);", "LOCK TABLE t;"]),
      fileDiff("migrations/a.sql", ["SELECT 1;"], ["DROP INDEX i;"]),
    ];
    const forward = evaluateMigrationSafety(parts.join(""));
    const reversed = evaluateMigrationSafety([...parts].reverse().join(""));
    expect(forward).toEqual(reversed);
    expect(forward.findings.map((f) => `${f.file}:${f.line}:${f.code}`)).toEqual([
      "migrations/a.sql:null:immutable-migration-edited",
      "migrations/a.sql:1:locking-ddl",
      "migrations/b.up.sql:null:missing-rollback",
      "migrations/b.up.sql:1:locking-ddl",
      "migrations/b.up.sql:2:locking-ddl",
    ]);
    expect(forward.summary).toBe(
      "Migration gate blocked: 5 blocking findings (locking-ddl, missing-rollback, immutable-migration-edited) in 2 migration files.",
    );
  });

  it("de-duplicates a file repeated in the diff and handles CRLF input", () => {
    const part = added("migrations/0011_x.up.sql", ["CREATE INDEX i ON t (a);"]) + added("migrations/0011_x.down.sql", ["SELECT 1;"]);
    const report = evaluateMigrationSafety((part + part).replace(/\n/g, "\r\n"));
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].rule).toBe("create-index-blocking");
  });
});
