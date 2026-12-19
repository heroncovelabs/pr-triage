// Plain-English PR risk summary built from a pull request's changed files.
//
// Zero runtime dependencies. The summary is always exactly three bullets, in a
// fixed order: untested source changes, migration scripts, and auth/billing
// touches. Paths are normalised, de-duplicated and sorted ordinally, so the
// same set of changed files always produces the same summary.

import { isTestPath } from "./diff_stats.js";

export interface PrRiskFindings {
  /** Changed source files with no matching changed test file. */
  untestedFiles: string[];
  migrationFiles: string[];
  authFiles: string[];
  billingFiles: string[];
}

export interface PrRiskExplanation extends PrRiskFindings {
  /** Always three bullets: untested changes, migrations, auth/billing. */
  bullets: [string, string, string];
}

export interface PrRiskExplainerOptions {
  /** Paths named per bullet (at least 1) before collapsing the rest into "and N more". */
  maxListedFiles?: number;
}

export const DEFAULT_MAX_LISTED_FILES = 3;

const SOURCE_EXTENSIONS = new Set([
  "c", "cc", "cjs", "cpp", "cs", "go", "h", "hpp", "java", "js", "jsx", "kt", "mjs",
  "mts", "php", "py", "rb", "rs", "scala", "swift", "ts", "tsx",
]);
const MIGRATION_DIRS = new Set(["migrations", "migration", "migrate", "alembic"]);
const AUTH_WORDS = new Set([
  "auth", "authn", "authz", "authentication", "authorization", "authenticate", "authorize",
  "login", "logout", "signin", "signup", "oauth", "sso", "saml", "jwt", "session", "sessions",
  "password", "passwords", "credential", "credentials", "permission", "permissions", "rbac",
]);
const BILLING_WORDS = new Set([
  "billing", "payment", "payments", "invoice", "invoices", "subscription", "subscriptions",
  "checkout", "stripe", "pricing", "refund", "refunds", "charge", "charges",
]);

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function extensionOf(path: string): string {
  const base = baseName(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function stripExtension(base: string): string {
  const dot = base.indexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Lower-cased module name a test file covers, e.g. `login.test.ts` -> `login`. */
function testedStem(path: string): string {
  const base = baseName(path).replace(/[._-](test|spec)s?(?=\.[^.]+$)/i, "");
  return stripExtension(base.replace(/^test_/, "").replace(/(?<=[a-z0-9])Tests?(?=\.)/, "")).toLowerCase();
}

/** Lower-cased words of a path, split on separators and camelCase boundaries. */
function pathWords(path: string): string[] {
  return path
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

export function isMigrationPath(path: string): boolean {
  const segments = normalizePath(path).split("/");
  const base = segments[segments.length - 1];
  return (
    segments.slice(0, -1).some((segment) => MIGRATION_DIRS.has(segment.toLowerCase())) ||
    /migration/i.test(base) ||
    /^V\d+(_\d+)*__.+\.sql$/.test(base)
  );
}

export function isAuthPath(path: string): boolean {
  return pathWords(path).some((word) => AUTH_WORDS.has(word));
}

export function isBillingPath(path: string): boolean {
  return pathWords(path).some((word) => BILLING_WORDS.has(word));
}

/**
 * Classifies changed files. Test files never count as migration, auth or
 * billing touches; migration scripts are reported in their own bullet rather
 * than as untested source.
 */
export function findPrRisks(changedFiles: readonly string[]): PrRiskFindings {
  const paths = [...new Set(changedFiles.map(normalizePath).filter((path) => path.length > 0))].sort(comparePaths);
  const testPaths = paths.filter((path) => isTestPath(path));
  const testedStems = new Set(testPaths.map(testedStem));
  const nonTestPaths = paths.filter((path) => !isTestPath(path));
  const migrationFiles = nonTestPaths.filter(isMigrationPath);

  return {
    untestedFiles: nonTestPaths.filter(
      (path) =>
        SOURCE_EXTENSIONS.has(extensionOf(path)) &&
        !isMigrationPath(path) &&
        !testedStems.has(stripExtension(baseName(path)).toLowerCase()),
    ),
    migrationFiles,
    authFiles: nonTestPaths.filter(isAuthPath),
    billingFiles: nonTestPaths.filter(isBillingPath),
  };
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function listFiles(files: readonly string[], maxListed: number): string {
  const shown = files.slice(0, maxListed);
  const hidden = files.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")} and ${hidden} more` : shown.join(", ");
}

/** Builds the three-bullet risk summary for a PR's changed files. */
export function explainPrRisk(
  changedFiles: readonly string[],
  options: PrRiskExplainerOptions = {},
): PrRiskExplanation {
  const maxListed = Math.max(1, Math.floor(options.maxListedFiles ?? DEFAULT_MAX_LISTED_FILES));
  const findings = findPrRisks(changedFiles);
  const { untestedFiles, migrationFiles, authFiles, billingFiles } = findings;

  const untested =
    untestedFiles.length === 0
      ? "Tests: every changed source file has a matching test change."
      : `Tests: ${plural(untestedFiles.length, "changed source file")} ${untestedFiles.length === 1 ? "has" : "have"} no matching test change (${listFiles(untestedFiles, maxListed)}).`;

  const migrations =
    migrationFiles.length === 0
      ? "Migrations: no migration scripts changed."
      : `Migrations: ${plural(migrationFiles.length, "migration script")} changed (${listFiles(migrationFiles, maxListed)}); check rollback and data impact before merging.`;

  const sensitive: string[] = [];
  if (authFiles.length > 0) sensitive.push(`auth code in ${plural(authFiles.length, "file")} (${listFiles(authFiles, maxListed)})`);
  if (billingFiles.length > 0) sensitive.push(`billing code in ${plural(billingFiles.length, "file")} (${listFiles(billingFiles, maxListed)})`);
  const authBilling =
    sensitive.length === 0
      ? "Auth/billing: no auth or billing code touched."
      : `Auth/billing: touches ${sensitive.join(" and ")}; get a careful review.`;

  return { ...findings, bullets: [untested, migrations, authBilling] };
}

/** Renders the summary as a Markdown bullet list ending with a newline. */
export function renderPrRiskSummary(changedFiles: readonly string[], options: PrRiskExplainerOptions = {}): string {
  return explainPrRisk(changedFiles, options).bullets.map((bullet) => `- ${bullet}\n`).join("");
}
