import { describe, expect, it } from "vitest";
import { runFullTriagePipeline } from "../src/pipeline.js";
import type { HistoryRun } from "../src/history.js";

const DEFAULT_FILE = "tests/unit/math.test.ts";
const DEFAULT_TEST_NAME = "math > adds numbers";
const ALL_CLEAR_MARKDOWN = "## PR Triage Summary\n\n✅ All clear: no findings to report.\n";

interface VitestFailureOptions {
  file?: string;
  testName?: string;
  message?: string;
}

function vitestFailure(options: VitestFailureOptions = {}): string {
  const file = options.file ?? DEFAULT_FILE;
  const testName = options.testName ?? DEFAULT_TEST_NAME;
  const message = options.message ?? "AssertionError: expected 1 to be 2";
  return [`FAIL ${file} > ${testName}`, message, ` ❯ ${file}:10:15`].join("\n");
}

function gitDiff(path: string, before: string, after: string): string {
  return [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    `-${before}`,
    `+${after}`,
  ].join("\n");
}

function historyFor(testId: string): HistoryRun[] {
  return Array.from({ length: 10 }, (_, index) => ({
    testId,
    passed: index !== 9,
    runId: `history-${index}`,
  }));
}

describe("runFullTriagePipeline", () => {
  describe("empty input", () => {
    it("returns an all-clear result with no failures or changed files", () => {
      const result = runFullTriagePipeline({ logText: "" });

      expect(result.redactedLog).toBe("");
      expect(result.redactionCount).toBe(0);
      expect(result.parsedFailures).toEqual([]);
      expect(result.findings).toEqual([]);
      expect(result.markdown).toBe(ALL_CLEAR_MARKDOWN);
      expect(result.sarif.runs[0].results).toEqual([]);
      expect(result.retry.classification).toBe("unknown");
      expect(result.retry.reasons).toContain("NO_FAILURES");
      expect(result.correlations).toEqual([]);
      expect(result.changedFiles).toEqual([]);
    });
  });

  describe("vitest failures and redaction", () => {
    it("redacts secrets from every public text artifact while preserving the failure", () => {
      const token = "gh" + "p_" + "a1B2".repeat(9);
      const logText = `${vitestFailure()}\nAuthorization: Bearer ${token}`;
      const result = runFullTriagePipeline({ logText });

      expect(result.redactionCount).toBeGreaterThanOrEqual(1);
      expect(result.redactedLog).not.toContain(token);
      expect(result.parsedFailures).toHaveLength(1);
      expect(result.parsedFailures[0]).toMatchObject({
        runner: "vitest",
        filePath: DEFAULT_FILE,
        testName: DEFAULT_TEST_NAME,
      });
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].category).toBe("code_regression");
      expect(result.classifications).toHaveLength(1);
      expect(result.parsedClassifications).toHaveLength(1);
      expect(result.deduplicatedClassifications).toHaveLength(1);
      expect(result.findings[0].severity.category).toBe("test");
      expect(result.markdown).toContain("PR Triage Summary");
      // renderTriageMarkdown escapes `>` inside table cells.
      expect(result.markdown).toContain("math \\> adds numbers");
      expect(result.sarif.runs[0].results[0].ruleId).toBe("code_regression");
      expect(result.markdown).not.toContain(token);
      expect(result.json).not.toContain(token);
      expect(result.sarifJson).not.toContain(token);
    });

    it("deduplicates the same failure reported by different runners", () => {
      // parseCiLog keys on runner + file + test name, so the same failure
      // reported by vitest and jest survives parsing as two entries. The
      // dedup fingerprint ignores the runner, collapsing them into one.
      const logText = [
        vitestFailure(),
        "",
        `FAIL ${DEFAULT_FILE}`,
        `  ● ${DEFAULT_TEST_NAME}`,
        "",
        "    AssertionError: expected 1 to be 2",
        "",
      ].join("\n");
      const result = runFullTriagePipeline({ logText });

      expect(result.parsedFailures).toHaveLength(2);
      expect(result.classifications).toHaveLength(2);
      expect(result.parsedClassifications).toHaveLength(2);
      expect(result.deduplicated).toHaveLength(1);
      expect(result.deduplicatedClassifications).toHaveLength(1);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].occurrences).toBe(2);
      expect(result.findings[0].jobNames).toEqual(["jest", "vitest"]);
    });
  });

  describe("diff correlation", () => {
    it("correlates a failing test with its changed source counterpart", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure(),
        diffText: gitDiff(
          "src/unit/math.ts",
          "export const add = (a: number, b: number) => a - b;",
          "export const add = (a: number, b: number) => a + b;",
        ),
      });

      expect(result.changedFiles).toContainEqual(
        expect.objectContaining({ path: "src/unit/math.ts", status: "modified" }),
      );
      expect(result.correlations[0].relation).toBe("test_counterpart");
      expect(result.findings[0].relatedFiles).toContain("src/unit/math.ts");
    });

    it("gives a changed failure file a direct correlation with score one", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure(),
        diffText: gitDiff(DEFAULT_FILE, "expect(add(1, 1)).toBe(1);", "expect(add(1, 1)).toBe(2);"),
      });

      expect(result.correlations[0]).toMatchObject({ relation: "direct", score: 1 });
      expect(result.correlations[0].matchedFiles).toContain(DEFAULT_FILE);
      expect(result.findings[0].relatedFiles).toContain(DEFAULT_FILE);
    });
  });

  describe("CODEOWNERS", () => {
    it("uses last-match-wins ownership and aligns owner matches with findings", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure(),
        codeownersText: "* @org/core\n*.ts @org/ts",
      });

      expect(result.findings[0].owners).toEqual(["@org/ts"]);
      expect(result.owners).toEqual([["@org/ts"]]);
      expect(result.ownerMatches.map((match) => match.failureId)).toEqual(
        result.findings.map((finding) => finding.id),
      );
      expect(result.ownerMatches[0]).toMatchObject({
        file: DEFAULT_FILE,
        owners: ["@org/ts"],
      });
      expect(result.codeownersRules).toHaveLength(2);
    });
  });

  describe("ignore rules", () => {
    it("removes ignored findings from reports, SARIF, and retry advice", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure(),
        ignoreText: "tests/unit/**  # known flaky\n",
      });

      expect(result.findings).toEqual([]);
      expect(result.ignoredFindings).toHaveLength(1);
      expect(result.ignored[0].rule.reason).toBe("known flaky");
      expect(result.markdown).toBe(ALL_CLEAR_MARKDOWN);
      expect(result.sarif.runs[0].results).toEqual([]);
      expect(result.retry.reasons).toContain("NO_FAILURES");
    });

    it("applies ecosystem-scoped rules only to the selected ecosystem", () => {
      const matching = runFullTriagePipeline({
        logText: vitestFailure(),
        ignoreText: "tests/unit/** ecosystem=vitest  # scoped vitest flake\n",
      });
      const nonMatching = runFullTriagePipeline({
        logText: vitestFailure(),
        ignoreText: "tests/unit/** ecosystem=pytest  # scoped pytest flake\n",
      });

      expect(matching.findings).toEqual([]);
      expect(matching.ignoredFindings).toHaveLength(1);
      expect(nonMatching.findings).toHaveLength(1);
      expect(nonMatching.ignoredFindings).toEqual([]);
    });

    it("honors the supplied now value for active and expired rules", () => {
      const now = new Date("2027-01-15T12:00:00Z");
      const active = runFullTriagePipeline({
        logText: vitestFailure(),
        ignoreText: "tests/unit/** expires=2027-02-01  # active flake\n",
        now,
      });
      const expired = runFullTriagePipeline({
        logText: vitestFailure(),
        ignoreText: "tests/unit/** expires=2027-01-01  # expired flake\n",
        now,
      });

      expect(active.findings).toEqual([]);
      expect(active.ignoredFindings).toHaveLength(1);
      expect(expired.findings).toHaveLength(1);
      expect(expired.ignoredFindings).toEqual([]);
    });
  });

  describe("retry advice", () => {
    it("recommends retrying a network connection failure", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure({ message: "Error: connect ECONNREFUSED 127.0.0.1:5432" }),
      });

      expect(result.retry.classification).toBe("transient");
      expect(result.retry.shouldRetry).toBe(true);
      expect(result.retry.reasons).toContain("NETWORK_ERROR");
    });

    it("does not recommend retrying an assertion failure", () => {
      const result = runFullTriagePipeline({ logText: vitestFailure() });

      expect(result.retry.classification).toBe("deterministic");
      expect(result.retry.shouldRetry).toBe(false);
      expect(result.retry.reasons).toContain("ASSERTION_FAILURE");
    });

    it("uses base history to identify a known flaky test", () => {
      const result = runFullTriagePipeline({
        logText: vitestFailure({ testName: "flaky test", message: "exit 1" }),
        history: historyFor("flaky test"),
      });

      expect(result.retry.classification).toBe("transient");
      expect(result.retry.shouldRetry).toBe(true);
      expect(result.retry.reasons).toContain("KNOWN_FLAKY_TEST");
    });
  });

  describe("log-level fallback classification", () => {
    it("creates a dependency finding when no runner failure can be parsed", () => {
      const result = runFullTriagePipeline({
        logText: "npm error ERESOLVE unable to resolve dependency tree",
      });

      expect(result.parsedFailures).toEqual([]);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].category).toBe("dependency_or_lockfile");
      expect(result.findings[0].ecosystem).toBe("unknown");
      expect(result.sarif.runs[0].results[0].ruleId).toBe("dependency_or_lockfile");
    });

    it("recognizes a tsc diagnostic without a runner failure", () => {
      const result = runFullTriagePipeline({
        logText: "src/a.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
      });

      expect(result.parsedFailures).toEqual([]);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].ecosystem).toBe("tsc");
      expect(result.findings[0].category).toBe("type_or_lint");
    });
  });

  describe("determinism", () => {
    it("returns deeply equal results and does not mutate history", () => {
      const history = historyFor(DEFAULT_TEST_NAME);
      const historySnapshot = history.map((run) => ({ ...run }));
      const input = {
        logText: vitestFailure({ message: "exit 1" }),
        diffText: gitDiff("src/unit/math.ts", "const value = 1;", "const value = 2;"),
        codeownersText: "* @org/core\n*.ts @org/ts",
        history,
      };

      const first = runFullTriagePipeline(input);
      const second = runFullTriagePipeline(input);

      expect(second).toEqual(first);
      expect(history).toEqual(historySnapshot);
    });
  });

  describe("lenient diff parsing", () => {
    it("accepts a newline-separated path list", () => {
      const result = runFullTriagePipeline({
        logText: "",
        diffText: "src/a.ts\nsrc/b.ts",
      });

      expect(result.changedFiles.map((file) => file.path)).toEqual(
        expect.arrayContaining(["src/a.ts", "src/b.ts"]),
      );
    });

    it("recovers git header paths when strict unified-diff parsing fails", () => {
      const malformedDiff = [
        "diff --git a/src/x.ts b/src/x.ts",
        "--- a/src/x.ts",
        "+++ b/src/x.ts",
        "@@ -1,2 +1,2 @@",
        " const value = 1;",
      ].join("\n");
      const result = runFullTriagePipeline({ logText: "", diffText: malformedDiff });

      expect(result.changedFiles.map((file) => file.path)).toContain("src/x.ts");
    });
  });

  describe("severity ranking", () => {
    it("ranks findings without cloning them or changing the findings array", () => {
      const logText = [
        vitestFailure({ file: "tests/unit/math.test.ts" }),
        vitestFailure({
          file: "tests/unit/build.test.ts",
          testName: "build > compiles",
          message: "npm run build failed: webpack compiled with errors",
        }),
      ].join("\n\n");
      const result = runFullTriagePipeline({ logText });

      expect(result.findings).toHaveLength(2);
      expect(result.rankedFindings).toHaveLength(2);
      expect(result.rankedFindings[0].severity.score).toBeGreaterThanOrEqual(
        result.rankedFindings[1].severity.score,
      );
      const matchingFinding = result.findings.find(
        (finding) => finding.id === result.rankedFindings[0].id,
      );
      expect(matchingFinding?.severity.category).toBe("build");
      expect(result.rankedFindings[0]).toBe(matchingFinding);
    });
  });
});
