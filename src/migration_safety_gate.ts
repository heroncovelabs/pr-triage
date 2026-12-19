// Migration safety gate for a PR's unified diff (`git diff` or `diff -u`).
//
// Zero runtime dependencies. Only database migration files are inspected:
// plain SQL migrations (golang-migrate, goose, dbmate, Flyway, diesel/sqlx),
// Prisma migrations (`prisma/migrations/<name>/migration.sql`) and Alembic
// revisions (`alembic/versions/*.py`, `migrations/versions/*.py`). The gate
// blocks on three kinds of problems:
//
// - locking-ddl: added DDL that holds a long table lock or rewrites the table;
// - missing-rollback: a new migration without a usable down/rollback step;
// - immutable-migration-edited: an already merged migration was edited,
//   renamed or deleted instead of being superseded by a new migration.
//
// Every finding is blocking. Findings are de-duplicated and sorted ordinally,
// so the same diff always produces the same verdict.

export type MigrationFramework = "sql" | "prisma" | "alembic";

export type MigrationFindingCode = "locking-ddl" | "missing-rollback" | "immutable-migration-edited";

export interface MigrationFinding {
  code: MigrationFindingCode;
  /** Specific rule that fired, e.g. `create-index-blocking`. */
  rule: string;
  severity: "blocking";
  framework: MigrationFramework;
  file: string;
  /** Post-change line of the offending statement; null for file-level findings. */
  line: number | null;
  message: string;
}

export interface MigrationSafetyReport {
  verdict: "pass" | "block";
  /** True when at least one finding exists. */
  blocking: boolean;
  /** Findings sorted by file, line (file-level first), code, rule and message. */
  findings: MigrationFinding[];
  /** Sorted paths of migration files touched by the diff. */
  migrationFiles: string[];
  /** One-line human-readable verdict. */
  summary: string;
}

export interface MigrationSafetyOptions {
  /**
   * Paths of migrations already merged to the main branch. When given, only
   * these are immutable; other pre-existing migrations (e.g. added earlier on
   * the same PR branch) may still be edited. When omitted, every migration
   * that exists before the change is treated as merged.
   */
  mergedMigrations?: readonly string[];
}

interface DiffLine {
  line: number;
  text: string;
}

interface FileChange {
  /** Post-change path; the pre-change path for deleted files. */
  path: string;
  /** Pre-change path; null for created files. */
  oldPath: string | null;
  created: boolean;
  removed: boolean;
  addedLines: DiffLine[];
  removedLines: DiffLine[];
}

interface MigrationFile extends FileChange {
  framework: MigrationFramework;
}

interface Statement {
  line: number;
  text: string;
}

interface LockingRule {
  rule: string;
  pattern: RegExp;
  /** The statement is safe when this also matches. */
  unless?: RegExp;
  message: string;
}

const CODE_ORDER: readonly MigrationFindingCode[] = ["locking-ddl", "missing-rollback", "immutable-migration-edited"];

const SQL_MIGRATION_DIRS = new Set(["migrations", "migration", "migrate", "schema_migrations"]);

const CONCURRENTLY = /\bCONCURRENTLY\b/i;

const SQL_LOCKING_RULES: readonly LockingRule[] = [
  {
    rule: "create-index-blocking",
    pattern: /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i,
    unless: CONCURRENTLY,
    message: "CREATE INDEX without CONCURRENTLY blocks writes to the table while the index builds.",
  },
  {
    rule: "drop-index-blocking",
    pattern: /\bDROP\s+INDEX\b/i,
    unless: CONCURRENTLY,
    message: "DROP INDEX without CONCURRENTLY takes an ACCESS EXCLUSIVE lock on the table.",
  },
  {
    rule: "reindex-blocking",
    pattern: /\bREINDEX\b/i,
    unless: CONCURRENTLY,
    message: "REINDEX without CONCURRENTLY blocks writes to the table while indexes rebuild.",
  },
  {
    rule: "column-type-change",
    pattern: /\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b|\b(?:MODIFY|CHANGE)\s+COLUMN\b/i,
    message: "Changing a column type rewrites the table under an exclusive lock.",
  },
  {
    rule: "set-not-null",
    pattern: /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/i,
    message: "SET NOT NULL scans the whole table under an ACCESS EXCLUSIVE lock; add a NOT VALID check constraint first.",
  },
  {
    rule: "validated-constraint",
    pattern: /\bADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:FOREIGN\s+KEY|CHECK)\b/i,
    unless: /\bNOT\s+VALID\b/i,
    message: "Adding a FOREIGN KEY or CHECK constraint validates every row under lock; add it NOT VALID and validate separately.",
  },
  {
    rule: "unique-constraint-without-index",
    pattern: /\bADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:UNIQUE|PRIMARY\s+KEY)\b/i,
    unless: /\bUSING\s+INDEX\b/i,
    message: "Adding a UNIQUE or PRIMARY KEY constraint builds its index under lock; build the index CONCURRENTLY and attach it USING INDEX.",
  },
  {
    rule: "table-rewrite",
    pattern: /\b(?:VACUUM\s+FULL|CLUSTER)\b/i,
    message: "VACUUM FULL and CLUSTER rewrite the table under an ACCESS EXCLUSIVE lock.",
  },
  {
    rule: "explicit-table-lock",
    pattern: /\bLOCK\s+(?:TABLE\b|TABLES\b)/i,
    message: "Explicit LOCK TABLE blocks concurrent traffic for the rest of the transaction.",
  },
];

const ALEMBIC_CONCURRENTLY = /\bpostgresql_concurrently\s*=\s*True\b/;

const ALEMBIC_LOCKING_RULES: readonly LockingRule[] = [
  {
    rule: "create-index-blocking",
    pattern: /\b(?:op|batch_op)\.create_index\s*\(/,
    unless: ALEMBIC_CONCURRENTLY,
    message: "op.create_index without postgresql_concurrently=True blocks writes to the table while the index builds.",
  },
  {
    rule: "drop-index-blocking",
    pattern: /\b(?:op|batch_op)\.drop_index\s*\(/,
    unless: ALEMBIC_CONCURRENTLY,
    message: "op.drop_index without postgresql_concurrently=True takes an ACCESS EXCLUSIVE lock on the table.",
  },
  {
    rule: "column-type-change",
    pattern: /\b(?:op|batch_op)\.alter_column\s*\([^]*\btype_\s*=/,
    message: "op.alter_column with type_= rewrites the table under an exclusive lock.",
  },
  {
    rule: "set-not-null",
    pattern: /\b(?:op|batch_op)\.alter_column\s*\([^]*\bnullable\s*=\s*False\b/,
    message: "op.alter_column with nullable=False scans the whole table under an ACCESS EXCLUSIVE lock.",
  },
  {
    rule: "validated-constraint",
    pattern: /\b(?:op|batch_op)\.create_(?:foreign_key|check_constraint)\s*\(/,
    message: "Creating a foreign key or check constraint validates every row under lock; add it NOT VALID via op.execute and validate separately.",
  },
  {
    rule: "unique-constraint-without-index",
    pattern: /\b(?:op|batch_op)\.create_(?:unique_constraint|primary_key)\s*\(/,
    message: "Creating a unique or primary key constraint builds its index under lock.",
  },
];

/** Raw SQL inside Alembic revisions is checked with the SQL rules. */
const ALEMBIC_RAW_SQL = /\b(?:op|batch_op)\.execute\s*\(/;

/** In-file down section markers used by goose, sql-migrate and dbmate. */
const SQL_DOWN_MARKER = /^\s*--\s*(?:\+goose\s+down|\+migrate\s+down|migrate:down)\b/i;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Strips a trailing timestamp, git quoting and the `a/` / `b/` prefix; null for `/dev/null`. */
function cleanPath(raw: string, prefix: "a/" | "b/"): string | null {
  let path = raw.split("\t")[0].trim();
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    path = path.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (path === "/dev/null") return null;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Collects added and removed lines per file. Malformed input is tolerated rather than rejected. */
function parseDiff(diffText: string): FileChange[] {
  const files: FileChange[] = [];
  let current: FileChange | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const startFile = (path: string | null, oldPath: string | null): FileChange => {
    const file: FileChange = {
      path: path ?? oldPath ?? "",
      oldPath,
      created: false,
      removed: false,
      addedLines: [],
      removedLines: [],
    };
    files.push(file);
    return file;
  };

  for (const line of diffText.split(/\r?\n/)) {
    if (current !== null && (oldRemaining > 0 || newRemaining > 0)) {
      const marker = line[0] ?? " ";
      if (marker === "+" && newRemaining > 0) {
        current.addedLines.push({ line: newLine, text: line.slice(1) });
        newLine += 1;
        newRemaining -= 1;
        continue;
      }
      if (marker === "-" && oldRemaining > 0) {
        current.removedLines.push({ line: oldLine, text: line.slice(1) });
        oldLine += 1;
        oldRemaining -= 1;
        continue;
      }
      if (marker === " " && oldRemaining > 0 && newRemaining > 0) {
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        continue;
      }
      if (marker === "\\") continue;
      oldRemaining = 0;
      newRemaining = 0;
    }

    if (line.startsWith("diff --git ")) {
      const match = /^diff --git (\S+) (\S+)$/.exec(line);
      current = match === null ? startFile(null, null) : startFile(cleanPath(match[2], "b/"), cleanPath(match[1], "a/"));
    } else if (line.startsWith("--- ")) {
      // Without a `diff --git` header, each `---` line starts a new file.
      if (current === null || current.addedLines.length + current.removedLines.length > 0) current = startFile(null, null);
      current.oldPath = cleanPath(line.slice(4), "a/");
      if (current.oldPath === null) current.created = true;
      else if (current.path === "") current.path = current.oldPath;
    } else if (current === null) {
      continue;
    } else if (line.startsWith("+++ ")) {
      const newPath = cleanPath(line.slice(4), "b/");
      if (newPath === null) {
        current.removed = true;
        if (current.oldPath !== null) current.path = current.oldPath;
      } else {
        current.path = newPath;
      }
    } else if (line.startsWith("new file mode ")) {
      current.created = true;
      current.oldPath = null;
    } else if (line.startsWith("deleted file mode ")) {
      current.removed = true;
    } else if (line.startsWith("rename from ")) {
      current.oldPath = line.slice("rename from ".length);
    } else if (line.startsWith("rename to ")) {
      current.path = line.slice("rename to ".length);
    } else {
      const hunk = HUNK_HEADER.exec(line);
      if (hunk !== null) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[3]);
        oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
        newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
      }
    }
  }
  return files.filter((file) => file.path !== "");
}

/** Migration framework a path belongs to; null for files the gate ignores. */
function frameworkOf(path: string): MigrationFramework | null {
  const lower = path.toLowerCase();
  const dirs = dirName(lower).split("/");
  const base = baseName(lower);
  if (base.endsWith(".sql")) {
    if (/(?:^|\/)prisma\/migrations\/[^/]+\/[^/]+$/.test(lower)) return "prisma";
    if (dirs.some((dir) => SQL_MIGRATION_DIRS.has(dir)) || /^[vur]\d*__/.test(base)) return "sql";
    return null;
  }
  if (base.endsWith(".py") && base !== "env.py" && base !== "__init__.py") {
    const versioned = dirs[dirs.length - 1] === "versions";
    if (versioned && (dirs.includes("alembic") || dirs.includes("migrations"))) return "alembic";
  }
  return null;
}

/** Flyway repeatable migrations (`R__name.sql`) are designed to be edited in place. */
function isRepeatable(path: string): boolean {
  return /^R__/i.test(baseName(path));
}

function isRollbackScript(path: string): boolean {
  const base = baseName(path);
  return /^U\d/i.test(base) || /(?:^|[._-])(?:down|rollback|revert|undo)(?:[._-]|$)/i.test(base);
}

/** Directory plus file stem without direction words, so `001_users.up.sql` pairs with `001_users.down.sql`. */
function pairingKey(path: string): string {
  const stem = baseName(path)
    .toLowerCase()
    .replace(/\.sql$/, "")
    .replace(/^[vu](?=\d)/, "")
    .replace(/(^|[._-])(?:up|down|rollback|revert|undo)(?=[._-]|$)/g, "$1")
    .replace(/[._-]+/g, "_")
    .replace(/^_|_$/g, "");
  return `${dirName(path)}/${stem}`;
}

/** Groups consecutive added lines into statements: SQL ends at `;`, Python at balanced brackets. */
function splitStatements(lines: readonly DiffLine[], framework: MigrationFramework): Statement[] {
  const statements: Statement[] = [];
  let parts: string[] = [];
  let start = 0;
  let previous = -1;
  let depth = 0;

  const flush = (): void => {
    const text = parts.join(" ").replace(/\s+/g, " ").trim();
    if (text !== "") statements.push({ line: start, text });
    parts = [];
    depth = 0;
  };

  for (const { line, text } of lines) {
    if (line !== previous + 1) flush();
    previous = line;
    if (framework === "alembic") {
      if (/^\s*#/.test(text)) continue;
      if (parts.length === 0) start = line;
      parts.push(text);
      for (const char of text) {
        if ("([{".includes(char)) depth += 1;
        else if (")]}".includes(char)) depth -= 1;
      }
      if (depth <= 0) flush();
      continue;
    }
    let rest = text.replace(/--.*$/, "");
    let semicolon = rest.indexOf(";");
    while (semicolon >= 0) {
      if (parts.length === 0) start = line;
      parts.push(rest.slice(0, semicolon));
      flush();
      rest = rest.slice(semicolon + 1);
      semicolon = rest.indexOf(";");
    }
    if (rest.trim() !== "") {
      if (parts.length === 0) start = line;
      parts.push(rest);
    }
  }
  flush();
  return statements;
}

function findLockingDdl(file: MigrationFile): MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  for (const statement of splitStatements(file.addedLines, file.framework)) {
    const rules =
      file.framework !== "alembic"
        ? SQL_LOCKING_RULES
        : ALEMBIC_RAW_SQL.test(statement.text)
          ? SQL_LOCKING_RULES
          : ALEMBIC_LOCKING_RULES;
    for (const { rule, pattern, unless, message } of rules) {
      if (!pattern.test(statement.text) || unless?.test(statement.text)) continue;
      findings.push({
        code: "locking-ddl",
        rule,
        severity: "blocking",
        framework: file.framework,
        file: file.path,
        line: statement.line,
        message,
      });
    }
  }
  return findings;
}

function hasSqlDownSection(file: MigrationFile): boolean {
  const marker = file.addedLines.findIndex(({ text }) => SQL_DOWN_MARKER.test(text));
  if (marker < 0) return false;
  return file.addedLines.slice(marker + 1).some(({ text }) => text.trim() !== "" && !/^\s*--/.test(text));
}

/** True when `def downgrade()` does more than `pass`, `...`, a docstring or `raise NotImplementedError`. */
function hasAlembicDowngrade(file: MigrationFile): boolean {
  const lines = file.addedLines;
  const def = lines.findIndex(({ text }) => /^\s*def\s+downgrade\s*\(/.test(text));
  if (def < 0) return false;
  const indentOf = (text: string): number => text.length - text.trimStart().length;
  const indent = indentOf(lines[def].text);
  const body: string[] = [];
  for (const { text } of lines.slice(def + 1)) {
    if (text.trim() !== "" && indentOf(text) <= indent) break;
    body.push(text);
  }
  return body
    .join("\n")
    .replace(/("""|''')[^]*?\1/g, "")
    .split("\n")
    .map((text) => text.trim())
    .some((text) => text !== "" && text !== "pass" && text !== "..." && !text.startsWith("#") && !/^raise\s+NotImplementedError\b/.test(text));
}

function findMissingRollbacks(files: readonly MigrationFile[]): MigrationFinding[] {
  const createdRollbacks = new Set(
    files.filter((file) => file.created && file.framework !== "alembic" && isRollbackScript(file.path)).map((file) => pairingKey(file.path)),
  );
  const findings: MigrationFinding[] = [];
  for (const file of files) {
    if (!file.created || isRepeatable(file.path)) continue;
    let message: string | null = null;
    if (file.framework === "alembic") {
      if (!hasAlembicDowngrade(file)) message = "New Alembic revision has no working downgrade(); implement it so the revision can be rolled back.";
    } else if (file.framework === "prisma") {
      if (isRollbackScript(file.path)) continue;
      if (!createdRollbacks.has(`${dirName(file.path)}/`)) {
        message = "New Prisma migration has no down.sql next to it; generate one with `prisma migrate diff` so it can be rolled back.";
      }
    } else {
      if (isRollbackScript(file.path)) continue;
      if (!hasSqlDownSection(file) && !createdRollbacks.has(pairingKey(file.path))) {
        message = "New SQL migration has no down section or matching down/rollback script.";
      }
    }
    if (message === null) continue;
    findings.push({
      code: "missing-rollback",
      rule: "missing-rollback",
      severity: "blocking",
      framework: file.framework,
      file: file.path,
      line: null,
      message,
    });
  }
  return findings;
}

function findImmutableEdits(files: readonly MigrationFile[], merged: ReadonlySet<string> | null): MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  for (const file of files) {
    const original = file.oldPath ?? file.path;
    if (file.created || isRepeatable(original)) continue;
    if (merged !== null && !merged.has(original)) continue;
    const renamed = original !== file.path;
    if (!renamed && !file.removed && file.addedLines.length + file.removedLines.length === 0) continue;
    const action = file.removed ? "Deletes" : renamed ? `Renames (to ${file.path})` : "Edits";
    findings.push({
      code: "immutable-migration-edited",
      rule: "immutable-migration-edited",
      severity: "blocking",
      framework: file.framework,
      file: original,
      line: null,
      message: `${action} a merged migration; environments that already applied it will drift. Add a new migration instead.`,
    });
  }
  return findings;
}

function compareFindings(a: MigrationFinding, b: MigrationFinding): number {
  if (a.file !== b.file) return compareStrings(a.file, b.file);
  if (a.line !== b.line) {
    if (a.line === null) return -1;
    if (b.line === null) return 1;
    return a.line - b.line;
  }
  if (a.code !== b.code) return CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code);
  if (a.rule !== b.rule) return compareStrings(a.rule, b.rule);
  return compareStrings(a.message, b.message);
}

function findingKey(finding: MigrationFinding): string {
  return JSON.stringify([finding.code, finding.rule, finding.file, finding.line, finding.message]);
}

/** Scans a PR's unified diff for unsafe changes to SQL, Prisma and Alembic migrations. */
export function evaluateMigrationSafety(diffText: string, options: MigrationSafetyOptions = {}): MigrationSafetyReport {
  const merged = options.mergedMigrations === undefined ? null : new Set(options.mergedMigrations);
  const migrations: MigrationFile[] = [];
  for (const file of parseDiff(diffText)) {
    const framework = frameworkOf(file.path) ?? (file.oldPath === null ? null : frameworkOf(file.oldPath));
    if (framework !== null) migrations.push({ ...file, framework });
  }

  const found = [
    ...migrations.flatMap(findLockingDdl),
    ...findMissingRollbacks(migrations),
    ...findImmutableEdits(migrations, merged),
  ];
  const unique = new Map(found.map((finding) => [findingKey(finding), finding]));
  const findings = [...unique.values()].sort(compareFindings);
  const migrationFiles = [...new Set(migrations.map((file) => file.path))].sort(compareStrings);
  const blocking = findings.length > 0;
  const codes = CODE_ORDER.filter((code) => findings.some((finding) => finding.code === code));
  const fileCount = `${migrationFiles.length} migration file${migrationFiles.length === 1 ? "" : "s"}`;

  return {
    verdict: blocking ? "block" : "pass",
    blocking,
    findings,
    migrationFiles,
    summary: blocking
      ? `Migration gate blocked: ${findings.length} blocking finding${findings.length === 1 ? "" : "s"} (${codes.join(", ")}) in ${fileCount}.`
      : `Migration gate passed: no blocking findings in ${fileCount}.`,
  };
}
