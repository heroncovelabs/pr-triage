// Rollback readiness check for a PR's unified diff (`git diff` or `diff -u`).
//
// Zero runtime dependencies. The diff is scanned for changes that cannot be
// undone by simply reverting the deploy: destructive database drops, removed
// public API (exported symbols and HTTP routes), large source changes shipped
// without a feature flag, and schema changes without a new versioned
// migration. Blockers are de-duplicated and sorted ordinally, so the same diff
// always produces the same verdict.

import { isTestPath } from "./diff_stats.js";

export type RollbackBlockerCode =
  | "destructive-db-drop"
  | "irreversible-api-removal"
  | "missing-feature-flag"
  | "unversioned-schema-change";

export interface RollbackBlocker {
  code: RollbackBlockerCode;
  /** File the blocker points at; null for PR-wide blockers. */
  file: string | null;
  /** Post-change line for added code, pre-change line for removed code; null when not line-specific. */
  line: number | null;
  message: string;
}

export interface RollbackReadinessReport {
  verdict: "ready" | "blocked";
  /** True when there are no blockers. */
  reversible: boolean;
  /** Blockers sorted by file (PR-wide first), line (file-level first), code and message. */
  blockers: RollbackBlocker[];
  /** Number of files in the diff. */
  filesChecked: number;
  /** One-line human-readable verdict. */
  summary: string;
}

export interface RollbackReadinessOptions {
  /**
   * Added non-test source lines at or above which the PR must reference a
   * feature flag. Use Infinity to disable the check.
   */
  featureFlagMinAddedLines?: number;
}

export const DEFAULT_FEATURE_FLAG_MIN_ADDED_LINES = 50;

interface DiffLine {
  line: number;
  text: string;
}

interface FileChange {
  /** Post-change path; the pre-change path for deleted files. */
  path: string;
  created: boolean;
  removed: boolean;
  addedLines: DiffLine[];
  removedLines: DiffLine[];
}

const SOURCE_EXTENSIONS = new Set([
  "cjs", "cs", "go", "java", "js", "jsx", "kt", "mjs", "mts", "php", "py", "rb", "rs", "scala", "ts", "tsx",
]);
const MIGRATION_DIRS = new Set(["migrations", "migration", "migrate", "alembic"]);

const SQL_DROP = /\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)\b/i;
const SQL_TRUNCATE = /\bTRUNCATE\s+(?:TABLE\s+)?["`\w]/;
const ORM_DROP = /\b(?:drop_table|remove_column|dropTable|dropColumn|dropSchema)\b/;

const EXPORT_DECLARATION =
  /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
const HTTP_ROUTE = /\b(?:app|router|server)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/i;

const FEATURE_FLAG = /feature[_-]?(?:flag|toggle|gate)|\bisEnabled\s*\(|\bflags?\.[A-Za-z_]|\b(?:FF|FEATURE)_[A-Z0-9_]+/i;

const CODE_ORDER: readonly RollbackBlockerCode[] = [
  "destructive-db-drop",
  "irreversible-api-removal",
  "missing-feature-flag",
  "unversioned-schema-change",
];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function extensionOf(path: string): string {
  const base = baseName(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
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
  let oldPath: string | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const startFile = (path: string | null): FileChange => {
    const file: FileChange = { path: path ?? "", created: false, removed: false, addedLines: [], removedLines: [] };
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
      current = startFile(match === null ? null : cleanPath(match[2], "b/"));
      oldPath = match === null ? null : cleanPath(match[1], "a/");
    } else if (line.startsWith("--- ")) {
      // Without a `diff --git` header, each `---` line starts a new file.
      if (current === null || current.addedLines.length + current.removedLines.length > 0) current = startFile(null);
      oldPath = cleanPath(line.slice(4), "a/");
      if (oldPath === null) current.created = true;
      else if (current.path === "") current.path = oldPath;
    } else if (current === null) {
      continue;
    } else if (line.startsWith("+++ ")) {
      const newPath = cleanPath(line.slice(4), "b/");
      if (newPath === null) {
        current.removed = true;
        if (oldPath !== null) current.path = oldPath;
      } else {
        current.path = newPath;
      }
    } else if (line.startsWith("new file mode ")) {
      current.created = true;
    } else if (line.startsWith("deleted file mode ")) {
      current.removed = true;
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

function isMigrationPath(path: string): boolean {
  return path
    .split("/")
    .slice(0, -1)
    .some((segment) => MIGRATION_DIRS.has(segment.toLowerCase()));
}

/** Down/rollback scripts are expected to drop what their up migration created. */
function isRollbackScript(path: string): boolean {
  return /(?:^|[._-])(?:down|rollback|revert)(?:[._-]|$)/i.test(baseName(path));
}

/** Migration files named with an ordering version, e.g. `20240101_add_users.sql` or `V3__users.sql`. */
function isVersionedMigration(path: string): boolean {
  const base = baseName(path);
  return /^V\d+(?:_\d+)*__/.test(base) || (isMigrationPath(path) && /^\d{3,}/.test(base));
}

/** Schema definitions that must evolve through versioned migrations. */
function isSchemaDefinition(path: string): boolean {
  const base = baseName(path).toLowerCase();
  return (
    base === "schema.prisma" ||
    base === "schema.rb" ||
    base === "structure.sql" ||
    base === "schema.sql" ||
    base.endsWith(".schema.json") ||
    (extensionOf(path) === "sql" && !isMigrationPath(path) && !isVersionedMigration(path))
  );
}

function isSourcePath(path: string): boolean {
  return SOURCE_EXTENSIONS.has(extensionOf(path)) && !isTestPath(path) && !isMigrationPath(path);
}

function isSqlComment(text: string): boolean {
  return /^\s*--/.test(text);
}

function findDestructiveDrops(files: readonly FileChange[]): RollbackBlocker[] {
  const blockers: RollbackBlocker[] = [];
  for (const file of files) {
    if (isTestPath(file.path) || isRollbackScript(file.path)) continue;
    for (const { line, text } of file.addedLines) {
      if (isSqlComment(text)) continue;
      const match = SQL_DROP.exec(text) ?? SQL_TRUNCATE.exec(text) ?? ORM_DROP.exec(text);
      if (match === null) continue;
      blockers.push({
        code: "destructive-db-drop",
        file: file.path,
        line,
        message: `Destructive database operation "${match[0].trim()}" loses data that a rollback cannot restore.`,
      });
    }
  }
  return blockers;
}

/** Exported symbol name or `METHOD /path` route key declared on a line, if any. */
function apiKey(text: string): string | null {
  const route = HTTP_ROUTE.exec(text);
  if (route !== null) return `${route[1].toUpperCase()} ${route[2]}`;
  const declaration = EXPORT_DECLARATION.exec(text);
  return declaration === null ? null : declaration[1];
}

function findApiRemovals(files: readonly FileChange[]): RollbackBlocker[] {
  const sourceFiles = files.filter((file) => isSourcePath(file.path));
  // A symbol re-declared anywhere in the diff was moved or rewritten, not removed.
  const kept = new Set<string>();
  for (const file of sourceFiles) {
    for (const { text } of file.addedLines) {
      const key = apiKey(text);
      if (key !== null) kept.add(key);
    }
  }
  const blockers: RollbackBlocker[] = [];
  for (const file of sourceFiles) {
    for (const { line, text } of file.removedLines) {
      const key = apiKey(text);
      if (key === null || kept.has(key)) continue;
      const what = key.includes(" ") ? `HTTP route ${key}` : `exported symbol "${key}"`;
      blockers.push({
        code: "irreversible-api-removal",
        file: file.path,
        line,
        message: `Removes ${what}; clients built against it break and cannot be rolled forward safely.`,
      });
    }
  }
  return blockers;
}

function findMissingFeatureFlag(files: readonly FileChange[], minAddedLines: number): RollbackBlocker[] {
  const sourceFiles = files.filter((file) => isSourcePath(file.path));
  const addedSourceLines = sourceFiles.reduce((sum, file) => sum + file.addedLines.length, 0);
  if (addedSourceLines === 0 || addedSourceLines < minAddedLines) return [];
  if (sourceFiles.some((file) => file.addedLines.some(({ text }) => FEATURE_FLAG.test(text)))) return [];
  return [
    {
      code: "missing-feature-flag",
      file: null,
      line: null,
      message: `Adds ${addedSourceLines} source lines without referencing a feature flag; gate the change so it can be switched off without a redeploy.`,
    },
  ];
}

function findUnversionedSchemaChanges(files: readonly FileChange[]): RollbackBlocker[] {
  const changed = files.filter((file) => file.addedLines.length + file.removedLines.length > 0 || file.created || file.removed);
  const addsVersionedMigration = changed.some((file) => file.created && isVersionedMigration(file.path));
  const blockers: RollbackBlocker[] = [];
  for (const file of changed) {
    if (isTestPath(file.path)) continue;
    if (isVersionedMigration(file.path) && !file.created) {
      blockers.push({
        code: "unversioned-schema-change",
        file: file.path,
        line: null,
        message: "Edits an existing versioned migration; add a new migration instead so environments stay in sync.",
      });
    } else if (isSchemaDefinition(file.path) && !addsVersionedMigration) {
      blockers.push({
        code: "unversioned-schema-change",
        file: file.path,
        line: null,
        message: "Changes a schema definition without adding a versioned migration.",
      });
    }
  }
  return blockers;
}

function compareBlockers(a: RollbackBlocker, b: RollbackBlocker): number {
  if (a.file !== b.file) {
    if (a.file === null) return -1;
    if (b.file === null) return 1;
    return compareStrings(a.file, b.file);
  }
  if (a.line !== b.line) return (a.line ?? 0) - (b.line ?? 0);
  if (a.code !== b.code) return CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code);
  return compareStrings(a.message, b.message);
}

function blockerKey(blocker: RollbackBlocker): string {
  return JSON.stringify([blocker.code, blocker.file, blocker.line, blocker.message]);
}

/** Evaluates whether a PR's unified diff can be safely rolled back. */
export function checkRollbackReadiness(
  diffText: string,
  options: RollbackReadinessOptions = {},
): RollbackReadinessReport {
  const minAddedLines = options.featureFlagMinAddedLines ?? DEFAULT_FEATURE_FLAG_MIN_ADDED_LINES;
  const files = parseDiff(diffText);
  const found = [
    ...findDestructiveDrops(files),
    ...findApiRemovals(files),
    ...findMissingFeatureFlag(files, minAddedLines),
    ...findUnversionedSchemaChanges(files),
  ];
  const unique = new Map(found.map((blocker) => [blockerKey(blocker), blocker]));
  const blockers = [...unique.values()].sort(compareBlockers);
  const filesChecked = new Set(files.map((file) => file.path)).size;
  const reversible = blockers.length === 0;
  const codes = CODE_ORDER.filter((code) => blockers.some((blocker) => blocker.code === code));

  return {
    verdict: reversible ? "ready" : "blocked",
    reversible,
    blockers,
    filesChecked,
    summary: reversible
      ? `Rollback ready: no blocking changes in ${filesChecked} file${filesChecked === 1 ? "" : "s"}.`
      : `Rollback blocked: ${blockers.length} blocking reason${blockers.length === 1 ? "" : "s"} (${codes.join(", ")}).`,
  };
}
