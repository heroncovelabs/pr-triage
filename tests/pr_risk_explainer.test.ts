import { describe, expect, it } from "vitest";
import {
  explainPrRisk,
  findPrRisks,
  isAuthPath,
  isBillingPath,
  isMigrationPath,
  renderPrRiskSummary,
} from "../src/pr_risk_explainer.js";

describe("explainPrRisk", () => {
  it("summarises untested files, migrations and auth/billing touches in three bullets", () => {
    const result = explainPrRisk([
      "src/auth/login.ts",
      "src/billing/invoice.ts",
      "src/utils.ts",
      "tests/utils.test.ts",
      "db/migrations/20240101_add_plan.sql",
      "README.md",
    ]);
    expect(result.untestedFiles).toEqual(["src/auth/login.ts", "src/billing/invoice.ts"]);
    expect(result.migrationFiles).toEqual(["db/migrations/20240101_add_plan.sql"]);
    expect(result.authFiles).toEqual(["src/auth/login.ts"]);
    expect(result.billingFiles).toEqual(["src/billing/invoice.ts"]);
    expect(result.bullets).toEqual([
      "Tests: 2 changed source files have no matching test change (src/auth/login.ts, src/billing/invoice.ts).",
      "Migrations: 1 migration script changed (db/migrations/20240101_add_plan.sql); check rollback and data impact before merging.",
      "Auth/billing: touches auth code in 1 file (src/auth/login.ts) and billing code in 1 file (src/billing/invoice.ts); get a careful review.",
    ]);
  });

  it("reports an all-clear summary when nothing risky changed", () => {
    expect(explainPrRisk(["src/utils.ts", "src/utils.spec.ts", "docs/guide.md"]).bullets).toEqual([
      "Tests: every changed source file has a matching test change.",
      "Migrations: no migration scripts changed.",
      "Auth/billing: no auth or billing code touched.",
    ]);
  });

  it("returns three all-clear bullets for an empty change set", () => {
    const result = explainPrRisk([]);
    expect(result.bullets).toHaveLength(3);
    expect(result.untestedFiles).toEqual([]);
    expect(result.migrationFiles).toEqual([]);
    expect(result.authFiles).toEqual([]);
    expect(result.billingFiles).toEqual([]);
  });

  it("uses singular wording for a single untested file", () => {
    expect(explainPrRisk(["src/a.ts"]).bullets[0]).toBe(
      "Tests: 1 changed source file has no matching test change (src/a.ts).",
    );
  });

  it("mentions only the sensitive area that was touched", () => {
    expect(explainPrRisk(["app/payments/stripe_webhook.py"]).bullets[2]).toBe(
      "Auth/billing: touches billing code in 1 file (app/payments/stripe_webhook.py); get a careful review.",
    );
    expect(explainPrRisk(["src/session.go"]).bullets[2]).toBe(
      "Auth/billing: touches auth code in 1 file (src/session.go); get a careful review.",
    );
  });

  it("collapses long file lists after maxListedFiles", () => {
    const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"];
    expect(explainPrRisk(files).bullets[0]).toBe(
      "Tests: 5 changed source files have no matching test change (src/a.ts, src/b.ts, src/c.ts and 2 more).",
    );
    expect(explainPrRisk(files, { maxListedFiles: 1 }).bullets[0]).toBe(
      "Tests: 5 changed source files have no matching test change (src/a.ts and 4 more).",
    );
    expect(explainPrRisk(files, { maxListedFiles: 0 }).bullets[0]).toContain("(src/a.ts and 4 more)");
  });

  it("is deterministic regardless of input order, duplicates and path style", () => {
    const a = explainPrRisk(["src/z.ts", "./src/auth.ts", "src\\a.ts", "src/z.ts", "  ", ""]);
    const b = explainPrRisk(["src/a.ts", "src/auth.ts", "src/z.ts"]);
    expect(a).toEqual(b);
    expect(a.untestedFiles).toEqual(["src/a.ts", "src/auth.ts", "src/z.ts"]);
  });
});

describe("findPrRisks", () => {
  it("matches source files to tests across naming conventions", () => {
    const result = findPrRisks([
      "src/parser.ts",
      "src/__tests__/parser.ts",
      "app/models.py",
      "tests/test_models.py",
      "src/main/java/OrderService.java",
      "src/test/java/OrderServiceTest.java",
      "pkg/server.go",
      "pkg/server_test.go",
      "lib/orphan.rb",
    ]);
    expect(result.untestedFiles).toEqual(["lib/orphan.rb"]);
  });

  it("ignores non-source files and migrations when looking for untested changes", () => {
    const result = findPrRisks(["package.json", "docs/auth.md", "db/migrate/001_create_users.rb"]);
    expect(result.untestedFiles).toEqual([]);
    expect(result.migrationFiles).toEqual(["db/migrate/001_create_users.rb"]);
    expect(result.authFiles).toEqual(["docs/auth.md"]);
  });

  it("does not count test files as auth, billing or migration touches", () => {
    const result = findPrRisks(["tests/auth.test.ts", "tests/billing.spec.ts", "tests/migrations/run.test.ts"]);
    expect(result.authFiles).toEqual([]);
    expect(result.billingFiles).toEqual([]);
    expect(result.migrationFiles).toEqual([]);
  });
});

describe("path classifiers", () => {
  it("detects migration scripts", () => {
    expect(isMigrationPath("db/migrations/001_init.sql")).toBe(true);
    expect(isMigrationPath("alembic/versions/abc123_add_col.py")).toBe(true);
    expect(isMigrationPath("src/db/V2_1__add_index.sql")).toBe(true);
    expect(isMigrationPath("src/AddUsersMigration.cs")).toBe(true);
    expect(isMigrationPath("src/db/schema.sql")).toBe(false);
    expect(isMigrationPath("src/migrator.ts")).toBe(false);
  });

  it("detects auth paths by whole words, including camelCase", () => {
    expect(isAuthPath("src/AuthService.ts")).toBe(true);
    expect(isAuthPath("src/oauth/callback.ts")).toBe(true);
    expect(isAuthPath("src/reset-password.tsx")).toBe(true);
    expect(isAuthPath("src/author.ts")).toBe(false);
    expect(isAuthPath("src/tokenizer.ts")).toBe(false);
  });

  it("detects billing paths by whole words", () => {
    expect(isBillingPath("src/billing/plan.ts")).toBe(true);
    expect(isBillingPath("src/CheckoutForm.tsx")).toBe(true);
    expect(isBillingPath("src/invoices.rb")).toBe(true);
    expect(isBillingPath("src/discharge.ts")).toBe(false);
  });
});

describe("renderPrRiskSummary", () => {
  it("renders the bullets as a Markdown list", () => {
    expect(renderPrRiskSummary([])).toBe(
      [
        "- Tests: every changed source file has a matching test change.",
        "- Migrations: no migration scripts changed.",
        "- Auth/billing: no auth or billing code touched.",
        "",
      ].join("\n"),
    );
  });
});
