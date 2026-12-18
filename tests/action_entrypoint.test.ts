import { describe, expect, it } from "vitest";
import {
  readActionInputs,
  renderActionStepSummary,
  runActionEntrypoint,
} from "../src/action_entrypoint.js";
import type { ActionEntrypointIo, ActionEnv } from "../src/action_entrypoint.js";

const VITEST_LOG = [
  " FAIL  src/math.test.ts > adds numbers",
  "AssertionError: expected 1 to be 2",
  " FAIL  tests/net.test.ts > fetches",
  "Error: connect ECONNREFUSED 127.0.0.1:5432",
  "",
].join("\n");

const TSC_LOG = "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n";

interface FakeIo extends ActionEntrypointIo {
  written: Map<string, string>;
}

function fakeIo(files: Record<string, string>, options: { failAppend?: boolean } = {}): FakeIo {
  const written = new Map<string, string>();
  return {
    written,
    readFile: async (path) => {
      if (!(path in files)) throw new Error(`ENOENT: no such file, open '${path}'`);
      return files[path];
    },
    appendFile: async (path, text) => {
      if (options.failAppend) throw new Error("EACCES: permission denied");
      written.set(path, (written.get(path) ?? "") + text);
    },
  };
}

function env(overrides: Record<string, string> = {}): ActionEnv {
  return { "INPUT_LOG-PATH": "ci.log", GITHUB_STEP_SUMMARY: "summary.md", ...overrides };
}

describe("readActionInputs", () => {
  it("reads inputs the way @actions/core names them", () => {
    expect(
      readActionInputs({
        "INPUT_LOG-PATH": "  logs/ci.log  ",
        "INPUT_CHANGED-FILES-PATH": "changed.txt",
        "INPUT_FAIL-ON": "error",
      }),
    ).toEqual({ logPath: "logs/ci.log", changedFilesPath: "changed.txt", failOn: "error" });
  });

  it("defaults fail-on to any and the changed-files list to none", () => {
    expect(readActionInputs({ "INPUT_LOG-PATH": "ci.log", "INPUT_CHANGED-FILES-PATH": "  " })).toEqual({
      logPath: "ci.log",
      changedFilesPath: null,
      failOn: "any",
    });
  });

  it("rejects a missing log path and an unknown fail-on value", () => {
    expect(() => readActionInputs({})).toThrow("Input required and not supplied: log-path");
    expect(() => readActionInputs({ "INPUT_LOG-PATH": "ci.log", "INPUT_FAIL-ON": "sometimes" })).toThrow(
      "Invalid fail-on value: sometimes",
    );
  });
});

describe("runActionEntrypoint", () => {
  it("classifies failures, correlates changed files and writes the step summary", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG, "changed.txt": "src/math.ts\nREADME.md\n" });
    const result = await runActionEntrypoint(env({ "INPUT_CHANGED-FILES-PATH": "changed.txt" }), io);

    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(1);
    expect(result.failures).toEqual([
      {
        id: "F1",
        category: "code_regression",
        confidence: expect.any(Number),
        file: "src/math.test.ts",
        testName: "adds numbers",
        summary: "adds numbers: AssertionError: expected 1 to be 2",
        relation: "test_counterpart",
        relatedFiles: ["src/math.ts"],
        blocking: true,
      },
      {
        id: "F2",
        category: "env_flake",
        confidence: expect.any(Number),
        file: "tests/net.test.ts",
        testName: "fetches",
        summary: "fetches: Error: connect ECONNREFUSED 127.0.0.1:5432",
        relation: "unrelated",
        relatedFiles: [],
        blocking: true,
      },
    ]);
    expect(result.summary).toEqual({
      totalFailures: 2,
      blockingFailures: 2,
      relatedToChanges: 1,
      changedFiles: 2,
      categories: { code_regression: 1, type_or_lint: 0, dependency_or_lockfile: 0, env_flake: 1, timeout: 0 },
    });
    expect(result.stepSummary).toBe(
      [
        "## PR Triage",
        "",
        "**2 failures**, 2 blocking, 1 related to 2 changed files",
        "",
        "| Category        | Count |",
        "| :-------------- | ----: |",
        "| code_regression |     1 |",
        "| env_flake       |     1 |",
        "",
        "| ID  | Category        | Location          | Summary                                             | Changed files                 | Blocking |",
        "| --- | --------------- | ----------------- | --------------------------------------------------- | ----------------------------- | -------- |",
        "| F1  | code_regression | src/math.test.ts  | adds numbers: AssertionError: expected 1 to be 2    | test counterpart: src/math.ts | yes      |",
        "| F2  | env_flake       | tests/net.test.ts | fetches: Error: connect ECONNREFUSED 127.0.0.1:5432 | unrelated                     | yes      |",
        "",
      ].join("\n"),
    );
    expect(io.written.get("summary.md")).toBe(result.stepSummary);
  });

  it("only blocks on change-caused failures when fail-on is error", async () => {
    const result = await runActionEntrypoint(env({ "INPUT_FAIL-ON": "error" }), fakeIo({ "ci.log": VITEST_LOG }));
    expect(result.failures.map((failure) => [failure.category, failure.blocking])).toEqual([
      ["code_regression", true],
      ["env_flake", false],
    ]);
    expect(result.summary.blockingFailures).toBe(1);
    expect(result.exitCode).toBe(1);

    const flakeOnly = await runActionEntrypoint(
      env({ "INPUT_FAIL-ON": "error" }),
      fakeIo({ "ci.log": "Error: getaddrinfo ENOTFOUND registry.npmjs.org\n" }),
    );
    expect(flakeOnly.summary.totalFailures).toBe(1);
    expect(flakeOnly.summary.blockingFailures).toBe(0);
    expect(flakeOnly.exitCode).toBe(0);
  });

  it("never fails the step when fail-on is never", async () => {
    const result = await runActionEntrypoint(env({ "INPUT_FAIL-ON": "never" }), fakeIo({ "ci.log": VITEST_LOG }));
    expect(result.summary.totalFailures).toBe(2);
    expect(result.summary.blockingFailures).toBe(0);
    expect(result.exitCode).toBe(0);
    expect(result.stepSummary).toContain("**2 failures**, 0 blocking\n");
  });

  it("falls back to log-level classification when no test runner output is found", async () => {
    const result = await runActionEntrypoint(env(), fakeIo({ "ci.log": TSC_LOG }));
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ id: "F1", category: "type_or_lint", file: null, relation: "unrelated" });
    expect(result.summary.changedFiles).toBe(0);
    expect(result.stepSummary).toContain("**1 failure**, 1 blocking\n");
    expect(result.exitCode).toBe(1);
  });

  it("reports an all-clear summary for a clean log", async () => {
    const io = fakeIo({ "ci.log": "\u001b[32m✓\u001b[0m all 12 tests passed\r\n" });
    const result = await runActionEntrypoint(env(), io);
    expect(result).toEqual({
      exitCode: 0,
      stepSummary: "## PR Triage\n\n✅ No failures found.\n",
      failures: [],
      summary: {
        totalFailures: 0,
        blockingFailures: 0,
        relatedToChanges: 0,
        changedFiles: 0,
        categories: { code_regression: 0, type_or_lint: 0, dependency_or_lockfile: 0, env_flake: 0, timeout: 0 },
      },
      error: null,
    });
    expect(io.written.get("summary.md")).toBe(result.stepSummary);
  });

  it("accepts a unified diff as the changed-file list", async () => {
    const diff = [
      "diff --git a/src/math.test.ts b/src/math.test.ts",
      "--- a/src/math.test.ts",
      "+++ b/src/math.test.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const result = await runActionEntrypoint(
      env({ "INPUT_CHANGED-FILES-PATH": "pr.diff" }),
      fakeIo({ "ci.log": VITEST_LOG, "pr.diff": diff }),
    );
    expect(result.failures[0]).toMatchObject({ relation: "direct", relatedFiles: ["src/math.test.ts"] });
    expect(result.summary).toMatchObject({ changedFiles: 1, relatedToChanges: 1 });
    expect(result.stepSummary).toContain("| direct: src/math.test.ts |");
  });

  it("escapes markdown table metacharacters from the log", async () => {
    const log = [" FAIL  src/a|b.test.ts > pipes | <tags>", "AssertionError: expected <div> to be |x|", ""].join("\n");
    const result = await runActionEntrypoint(env(), fakeIo({ "ci.log": log }));
    const row = result.stepSummary.split("\n").find((line) => line.startsWith("| F1"));
    expect(row).toBeDefined();
    expect(row).not.toMatch(/<div>|<tags>/);
    expect(row).toContain("&lt;div&gt;");
    expect(row?.split(/(?<!\\)\|/)).toHaveLength(8);
  });

  it("is deterministic across runs", async () => {
    const files = { "ci.log": VITEST_LOG, "changed.txt": "src/math.ts\n" };
    const vars = env({ "INPUT_CHANGED-FILES-PATH": "changed.txt" });
    const first = await runActionEntrypoint(vars, fakeIo(files));
    const second = await runActionEntrypoint(vars, fakeIo(files));
    expect(second).toEqual(first);
  });

  it("does not write a step summary when GITHUB_STEP_SUMMARY is unset", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    const result = await runActionEntrypoint({ "INPUT_LOG-PATH": "ci.log" }, io);
    expect(result.exitCode).toBe(1);
    expect(result.stepSummary).toContain("## PR Triage");
    expect(io.written.size).toBe(0);
  });

  it("returns a usage exit code and error summary when the log path input is missing", async () => {
    const io = fakeIo({});
    const result = await runActionEntrypoint({ GITHUB_STEP_SUMMARY: "summary.md" }, io);
    expect(result.exitCode).toBe(2);
    expect(result.error).toBe("Input required and not supplied: log-path");
    expect(result.failures).toEqual([]);
    expect(result.summary.totalFailures).toBe(0);
    expect(result.stepSummary).toBe(
      [
        "## PR Triage",
        "",
        "❌ Triage could not run:",
        "",
        "| Error                                     |",
        "| ----------------------------------------- |",
        "| Input required and not supplied: log-path |",
        "",
      ].join("\n"),
    );
    expect(io.written.get("summary.md")).toBe(result.stepSummary);
  });

  it("returns a usage exit code for an invalid fail-on value", async () => {
    const result = await runActionEntrypoint(env({ "INPUT_FAIL-ON": "maybe" }), fakeIo({ "ci.log": VITEST_LOG }));
    expect(result.exitCode).toBe(2);
    expect(result.error).toBe("Invalid fail-on value: maybe (expected any, error, never)");
  });

  it("returns a usage exit code when an input file cannot be read", async () => {
    const missingLog = await runActionEntrypoint(env(), fakeIo({}));
    expect(missingLog.exitCode).toBe(2);
    expect(missingLog.error).toBe("Could not read log file ci.log: ENOENT: no such file, open 'ci.log'");

    const missingList = await runActionEntrypoint(
      env({ "INPUT_CHANGED-FILES-PATH": "changed.txt" }),
      fakeIo({ "ci.log": VITEST_LOG }),
    );
    expect(missingList.exitCode).toBe(2);
    expect(missingList.error).toBe(
      "Could not read changed-files list changed.txt: ENOENT: no such file, open 'changed.txt'",
    );
  });

  it("returns a usage exit code when the step summary cannot be written", async () => {
    const result = await runActionEntrypoint(env(), fakeIo({ "ci.log": VITEST_LOG }, { failAppend: true }));
    expect(result.exitCode).toBe(2);
    expect(result.error).toBe("Could not write step summary summary.md: EACCES: permission denied");
    expect(result.summary.totalFailures).toBe(2);
  });
});

describe("renderActionStepSummary", () => {
  it("lists categories in a fixed order regardless of failure order", () => {
    const failure = {
      confidence: 1,
      file: null,
      testName: null,
      relation: "unrelated" as const,
      relatedFiles: [],
      blocking: false,
    };
    const markdown = renderActionStepSummary(
      [
        { ...failure, id: "F1", category: "timeout", summary: "Test timed out in 5000ms" },
        { ...failure, id: "F2", category: "dependency_or_lockfile", summary: "npm ERR! code ERESOLVE" },
      ],
      {
        totalFailures: 2,
        blockingFailures: 0,
        relatedToChanges: 0,
        changedFiles: 0,
        categories: { code_regression: 0, type_or_lint: 0, dependency_or_lockfile: 1, env_flake: 0, timeout: 1 },
      },
    );
    expect(markdown.indexOf("| dependency_or_lockfile |")).toBeLessThan(markdown.indexOf("| timeout                |"));
    expect(markdown).not.toContain("| code_regression");
  });
});
