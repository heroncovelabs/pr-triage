// Built-in demo CI failures so pr-triage can be tried with zero setup.
//
// Each scenario bundles a realistic failing CI log, the unified diff of the PR
// that caused it and the repository's CODEOWNERS file. runDemoScenario feeds
// them through the regular triage pipeline. Everything is static text, so the
// same scenario always produces the same result.

import { buildFindings } from "./cli.js";
import { parseUnifiedDiffStats } from "./diff_stats.js";
import { matchCodeowners, parseCodeowners } from "./owners.js";
import { renderTriageMarkdown } from "./render.js";
import type { TriageFinding } from "./render.js";

export type DemoScenarioName = "pytest" | "vitest" | "go-test" | "tsc";

export interface DemoCiScenario {
  name: DemoScenarioName;
  title: string;
  // CI command whose output is captured in `log`.
  command: string;
  log: string;
  diff: string;
  codeowners: string;
}

export interface DemoFileOwners {
  path: string;
  owners: string[];
}

export interface DemoScenarioResult {
  name: DemoScenarioName;
  findings: TriageFinding[];
  // Paths touched by the scenario diff, sorted.
  changedFiles: string[];
  // CODEOWNERS owners for every changed or failing file, sorted by path.
  owners: DemoFileOwners[];
  // Unique owners across `owners`, sorted.
  reviewers: string[];
  markdown: string;
}

function text(...lines: string[]): string {
  return lines.join("\n") + "\n";
}

const PYTEST_SCENARIO: DemoCiScenario = {
  name: "pytest",
  title: "pytest: invoice discount dropped from total",
  command: "python -m pytest",
  log: text(
    "============================= test session starts ==============================",
    "platform linux -- Python 3.12.3, pytest-8.2.0, pluggy-1.5.0",
    "rootdir: /home/runner/work/shop/shop",
    "configfile: pyproject.toml",
    "collected 12 items",
    "",
    "tests/billing/test_invoice.py ..F.                                       [ 33%]",
    "tests/billing/test_tax.py ........                                       [100%]",
    "",
    "=================================== FAILURES ===================================",
    "_________________________ test_total_applies_discount __________________________",
    "",
    "    def test_total_applies_discount():",
    '        invoice = Invoice(items=[LineItem("widget", 2, Decimal("10.00"))], discount=Decimal("0.10"))',
    '>       assert invoice.total() == Decimal("18.00")',
    "E       AssertionError: assert Decimal('20.00') == Decimal('18.00')",
    "E        +  where Decimal('20.00') = <bound method Invoice.total of Invoice(items=1)>()",
    "",
    "tests/billing/test_invoice.py:27: AssertionError",
    "=========================== short test summary info ============================",
    "FAILED tests/billing/test_invoice.py::test_total_applies_discount - AssertionError: assert Decimal('20.00') == Decimal('18.00')",
    "========================= 1 failed, 11 passed in 0.84s =========================",
  ),
  diff: text(
    "diff --git a/src/billing/invoice.py b/src/billing/invoice.py",
    "index 3f2a9c1..8b7d4e0 100644",
    "--- a/src/billing/invoice.py",
    "+++ b/src/billing/invoice.py",
    "@@ -18,7 +18,7 @@ class Invoice:",
    " ",
    "     def total(self) -> Decimal:",
    '         subtotal = sum((item.amount() for item in self.items), Decimal("0"))',
    '-        return (subtotal * (Decimal("1") - self.discount)).quantize(CENTS)',
    "+        return subtotal.quantize(CENTS)",
    " ",
    "     def __repr__(self) -> str:",
    '         return f"Invoice(items={len(self.items)})"',
  ),
  codeowners: text(
    "# Default reviewers for everything in the repository.",
    "*                  @acme/platform",
    "/src/billing/      @acme/payments",
    "/tests/billing/    @acme/payments @acme/qa",
  ),
};

const VITEST_SCENARIO: DemoCiScenario = {
  name: "vitest",
  title: "vitest: slugify no longer collapses repeated separators",
  command: "npx vitest run",
  log: text(
    "",
    " RUN  v3.0.9 /home/runner/work/web/web",
    "",
    " ✓ tests/utils/format.test.ts (6 tests) 4ms",
    " ❯ tests/utils/slugify.test.ts (4 tests | 1 failed) 7ms",
    "   × slugify > collapses repeated separators 3ms",
    "     → expected 'hello--world' to be 'hello-world' // Object.is equality",
    "",
    "⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯",
    "",
    " FAIL  tests/utils/slugify.test.ts > slugify > collapses repeated separators",
    "AssertionError: expected 'hello--world' to be 'hello-world' // Object.is equality",
    "",
    'Expected: "hello-world"',
    'Received: "hello--world"',
    "",
    " ❯ tests/utils/slugify.test.ts:18:37",
    "     16|",
    '     17|   it("collapses repeated separators", () => {',
    '     18|     expect(slugify("Hello  World")).toBe("hello-world");',
    "       |                                     ^",
    "     19|   });",
    "     20| });",
    "",
    "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
    "",
    " Test Files  1 failed | 1 passed (2)",
    "      Tests  1 failed | 9 passed (10)",
    "   Start at  14:03:12",
    "   Duration  412ms",
  ),
  diff: text(
    "diff --git a/src/utils/slugify.ts b/src/utils/slugify.ts",
    "index 5d1e2f3..a9c4b72 100644",
    "--- a/src/utils/slugify.ts",
    "+++ b/src/utils/slugify.ts",
    "@@ -1,7 +1,7 @@",
    " export function slugify(input: string): string {",
    "   return input",
    "     .trim()",
    "     .toLowerCase()",
    '-    .replace(/[^a-z0-9]+/g, "-")',
    '+    .replace(/[^a-z0-9]/g, "-")',
    '     .replace(/^-+|-+$/g, "");',
    " }",
  ),
  codeowners: text(
    "*                @acme/web",
    "/src/utils/      @acme/web-platform",
    "*.test.ts        @acme/web-qa",
  ),
};

const GO_TEST_SCENARIO: DemoCiScenario = {
  name: "go-test",
  title: "go test: hour durations parsed as minutes",
  command: "go test ./...",
  log: text(
    "=== RUN   TestParseDuration",
    "=== RUN   TestParseDuration/minutes",
    "=== RUN   TestParseDuration/hours",
    "--- FAIL: TestParseDuration (0.00s)",
    "    --- PASS: TestParseDuration/minutes (0.00s)",
    "    --- FAIL: TestParseDuration/hours (0.00s)",
    '        duration_test.go:31: ParseDuration("2h") = 2m0s, want 2h0m0s',
    "=== RUN   TestFormatDuration",
    "--- PASS: TestFormatDuration (0.00s)",
    "FAIL",
    "FAIL\tgithub.com/acme/scheduler/internal/timeutil\t0.012s",
    "ok  \tgithub.com/acme/scheduler/internal/queue\t0.031s",
    "FAIL",
  ),
  diff: text(
    "diff --git a/internal/timeutil/duration.go b/internal/timeutil/duration.go",
    "index 7c0ffee..1d2e3f4 100644",
    "--- a/internal/timeutil/duration.go",
    "+++ b/internal/timeutil/duration.go",
    "@@ -24,7 +24,7 @@ func ParseDuration(s string) (time.Duration, error) {",
    " \tcase 'm':",
    " \t\treturn time.Duration(n) * time.Minute, nil",
    " \tcase 'h':",
    "-\t\treturn time.Duration(n) * time.Hour, nil",
    "+\t\treturn time.Duration(n) * time.Minute, nil",
    " \tdefault:",
    ' \t\treturn 0, fmt.Errorf("unknown unit %q", unit)',
    " \t}",
  ),
  codeowners: text(
    "*                      @acme/backend",
    "/internal/timeutil/    @acme/scheduling",
    "*_test.go              @acme/scheduling @acme/qa",
  ),
};

const TSC_SCENARIO: DemoCiScenario = {
  name: "tsc",
  title: "tsc: ClientOptions fields changed under existing callers",
  command: "npm run typecheck",
  log: text(
    "",
    "> web@1.4.0 typecheck",
    "> tsc --noEmit",
    "",
    "src/api/client.ts(42,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.",
    "  Type 'undefined' is not assignable to type 'string'.",
    "src/api/client.ts(58,19): error TS2339: Property 'retries' does not exist on type 'ClientOptions'.",
    "",
    "Found 2 errors in the same file, starting at: src/api/client.ts:42",
    "",
    "Error: Process completed with exit code 2.",
  ),
  diff: text(
    "diff --git a/src/api/types.ts b/src/api/types.ts",
    "index 2b4c6d8..9e0f1a3 100644",
    "--- a/src/api/types.ts",
    "+++ b/src/api/types.ts",
    "@@ -1,5 +1,4 @@",
    " export interface ClientOptions {",
    "-  baseUrl: string;",
    "-  retries: number;",
    "+  baseUrl?: string;",
    "   timeoutMs: number;",
    " }",
  ),
  codeowners: text(
    "*              @acme/web",
    "/src/api/      @acme/api-clients",
  ),
};

export const DEMO_CI_SCENARIOS: Readonly<Record<DemoScenarioName, Readonly<DemoCiScenario>>> =
  Object.freeze({
    pytest: Object.freeze(PYTEST_SCENARIO),
    vitest: Object.freeze(VITEST_SCENARIO),
    "go-test": Object.freeze(GO_TEST_SCENARIO),
    tsc: Object.freeze(TSC_SCENARIO),
  });

export const DEMO_SCENARIO_NAMES = Object.freeze(
  Object.keys(DEMO_CI_SCENARIOS) as DemoScenarioName[],
);

function isDemoScenarioName(name: string): name is DemoScenarioName {
  return Object.prototype.hasOwnProperty.call(DEMO_CI_SCENARIOS, name);
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function runDemoScenario(name: string): DemoScenarioResult {
  if (!isDemoScenarioName(name)) {
    throw new RangeError(
      `Unknown demo scenario: ${JSON.stringify(name)} (expected one of: ${DEMO_SCENARIO_NAMES.join(", ")})`,
    );
  }
  const scenario = DEMO_CI_SCENARIOS[name];
  const changedFiles = parseUnifiedDiffStats(scenario.diff).files.map((file) => file.path);
  const findings = buildFindings(scenario.log, changedFiles);

  const rules = parseCodeowners(scenario.codeowners);
  const failingFiles = findings.flatMap((finding) => (finding.file === undefined ? [] : [finding.file]));
  const owners = [...new Set([...changedFiles, ...failingFiles])]
    .sort(compareStrings)
    .map((path) => ({ path, owners: matchCodeowners(path, rules) }));
  const reviewers = [...new Set(owners.flatMap((entry) => entry.owners))].sort(compareStrings);

  return {
    name,
    findings,
    changedFiles,
    owners,
    reviewers,
    markdown: renderTriageMarkdown({ findings }),
  };
}
