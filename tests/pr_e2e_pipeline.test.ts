import { describe, expect, it } from "vitest";
import type { FetchInitLike, FetchLike } from "../src/github_api_commenter.js";
import { STICKY_MARKER } from "../src/pr_comment_renderer.js";
import { runPrE2ePipeline, type PrTarget } from "../src/pr_e2e_pipeline.js";
import { REDACTED } from "../src/redact_log.js";

const API = "https://api.github.com";
const LIST_URL = `${API}/repos/acme/widgets/issues/7/comments?per_page=100`;
const TARGET: PrTarget = { token: "hunter2", owner: "acme", repo: "widgets", pullNumber: 7 };

const VITEST_LOG = [
  "\u001b[31m FAIL \u001b[0m tests/unit/math.test.ts > math > adds numbers",
  "AssertionError: expected 1 to be 2",
  "",
].join("\n");

const MIXED_LOG = [
  " FAIL  tests/unit/math.test.ts > math > adds numbers",
  "AssertionError: expected 1 to be 2",
  "",
  "FAILED tests/test_math.py::test_add - assert 3 == 4",
  "--- FAIL: TestAdd (0.00s)",
  "    math_test.go:12: boom",
].join("\n");

interface Reply {
  status?: number;
  body?: unknown;
}

interface Call {
  url: string;
  init: FetchInitLike;
}

// Replays canned replies in order and records every request.
function fakeFetch(replies: Reply[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...replies];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const reply = queue.shift();
    if (reply === undefined) throw new Error(`unexpected request: ${init.method} ${url}`);
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => (reply.body === undefined ? "" : JSON.stringify(reply.body)),
    };
  };
  return { fetch, calls };
}

const sticky = (id: number, body: string) => ({
  id,
  body,
  user: { login: "github-actions[bot]" },
  html_url: `https://github.com/acme/widgets/pull/7#issuecomment-${id}`,
});

describe("runPrE2ePipeline: triage outputs", () => {
  it("parses, classifies and renders every output for a vitest failure", async () => {
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, verifyCommand: "npx vitest run" });

    expect(result.failures).toEqual([
      {
        finding: {
          ecosystem: "vitest",
          file: "tests/unit/math.test.ts",
          line: null,
          testName: "math > adds numbers",
          summary: "AssertionError: expected 1 to be 2",
        },
        category: "code_regression",
        message: "AssertionError: expected 1 to be 2",
      },
    ]);
    expect(result.report.ecosystem).toBe("vitest");
    expect(result.report.suggestedVerifyCommand).toBe("npx vitest run");

    expect(result.commentBody.startsWith(`${STICKY_MARKER}\n### PR triage: 1 failure (vitest)`)).toBe(true);
    expect(result.commentBody).toContain("- `tests/unit/math.test.ts` **math &gt; adds numbers**: AssertionError");
    expect(result.commentBody).toContain("Verify locally: `npx vitest run`");

    expect(result.annotations).toEqual([
      "::error file=tests/unit/math.test.ts,title=math > adds numbers::AssertionError: expected 1 to be 2",
    ]);

    const [run] = result.sarif.runs;
    expect(result.sarif.version).toBe("2.1.0");
    expect(run.results).toHaveLength(1);
    expect(run.results[0].ruleId).toBe("pr-triage/vitest");
    expect(run.results[0].locations?.[0].physicalLocation.artifactLocation.uri).toBe("tests/unit/math.test.ts");
    expect(JSON.parse(result.sarifJson)).toEqual(result.sarif);
    expect(result.sarifJson.endsWith("\n")).toBe(true);

    expect(result.posting).toBeNull();
  });

  it("handles several runners and sorts findings deterministically", async () => {
    const result = await runPrE2ePipeline({ logText: MIXED_LOG });

    expect(result.failures.map((f) => f.finding.ecosystem)).toEqual(["vitest", "pytest", "unknown"]);
    expect(result.report.findings.map((f) => f.file)).toEqual([
      "math_test.go",
      "tests/test_math.py",
      "tests/unit/math.test.ts",
    ]);
    expect(result.commentBody).toContain("### PR triage: 3 failures");
    expect(result.commentBody).not.toContain("Verify locally");
    expect(result.annotations).toHaveLength(3);
    expect(result.sarif.runs[0].results.map((r) => r.ruleId)).toEqual([
      "pr-triage/pytest",
      "pr-triage/vitest",
      "pr-triage/unknown",
    ]);
  });

  it("is deterministic across runs", async () => {
    const first = await runPrE2ePipeline({ logText: MIXED_LOG, toolVersion: "1.2.3" });
    const second = await runPrE2ePipeline({ logText: MIXED_LOG, toolVersion: "1.2.3" });
    expect(second).toEqual(first);
  });

  it("redacts secrets before they reach any output", async () => {
    const secret = "ghp_" + "a".repeat(36);
    const log = `FAILED tests/test_auth.py::test_login - token ${secret} rejected`;
    const result = await runPrE2ePipeline({ logText: log });

    expect(result.redactionCount).toBe(1);
    expect(result.redactedLog).not.toContain(secret);
    for (const output of [result.commentBody, result.annotations.join("\n"), result.sarifJson]) {
      expect(output).not.toContain(secret);
      expect(output).toContain(REDACTED);
    }
  });

  it("renders an all-clear comment for logs without failures", async () => {
    const result = await runPrE2ePipeline({ logText: "✓ tests/a.test.ts (3 tests)\nAll good\n" });

    expect(result.failures).toEqual([]);
    expect(result.report.findings).toEqual([]);
    expect(result.commentBody).toBe(`${STICKY_MARKER}\n### PR triage: all clear\n\nNo failures found.\n`);
    expect(result.annotations).toEqual([]);
    expect(result.sarif.runs[0].results).toEqual([]);
  });

  it("handles an empty log", async () => {
    const result = await runPrE2ePipeline({ logText: "" });
    expect(result.redactionCount).toBe(0);
    expect(result.failures).toEqual([]);
    expect(result.commentBody).toContain("all clear");
  });

  it("emits warnings for environmental failures and caps annotations per level", async () => {
    const log = [
      "FAILED tests/test_a.py::test_a - assert 1 == 2",
      "FAILED tests/test_b.py::test_b - assert 1 == 2",
      "FAILED tests/test_c.py::test_c - assert 1 == 2",
      "FAILED tests/test_net.py::test_net - ConnectionResetError: [Errno 104] Connection reset by peer",
    ].join("\n");
    const result = await runPrE2ePipeline({ logText: log, maxAnnotationsPerLevel: 2 });

    expect(result.failures.map((f) => f.category)).toEqual([
      "code_regression",
      "code_regression",
      "code_regression",
      "env_flake",
    ]);
    expect(result.annotations).toEqual([
      "::error file=tests/test_a.py,title=test_a::assert 1 == 2",
      "::error file=tests/test_b.py,title=test_b::assert 1 == 2",
      expect.stringMatching(/^::warning file=tests\/test_net\.py,title=test_net::ConnectionResetError/),
      "::notice::Annotations truncated: omitted 1 error annotation(s).",
    ]);
  });

  it("rejects an invalid annotation cap", async () => {
    await expect(runPrE2ePipeline({ logText: VITEST_LOG, maxAnnotationsPerLevel: 0 })).rejects.toThrow(RangeError);
  });

  it("records the tool version in the SARIF driver only when given", async () => {
    const withVersion = await runPrE2ePipeline({ logText: VITEST_LOG, toolVersion: "1.2.3" });
    const withoutVersion = await runPrE2ePipeline({ logText: VITEST_LOG });
    expect(withVersion.sarif.runs[0].tool.driver.version).toBe("1.2.3");
    expect("version" in withoutVersion.sarif.runs[0].tool.driver).toBe(false);
  });
});

describe("runPrE2ePipeline: posting", () => {
  it("never calls fetch without a target", async () => {
    const { fetch, calls } = fakeFetch([]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, fetch });
    expect(result.posting).toBeNull();
    expect(calls).toEqual([]);
  });

  it("requires a target for live posting", async () => {
    await expect(runPrE2ePipeline({ logText: VITEST_LOG, dryRun: false })).rejects.toThrow(
      "live posting (dryRun: false) requires a target",
    );
  });

  it("is dry by default: lists comments but sends no write", async () => {
    const { fetch, calls } = fakeFetch([{ body: [] }]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, fetch });

    expect(result.posting).toEqual({
      action: "would-create",
      dryRun: true,
      commentId: null,
      url: null,
      body: result.commentBody,
    });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([`GET ${LIST_URL}`]);
  });

  it("plans an update in dry-run when a stale sticky comment exists", async () => {
    const { fetch, calls } = fakeFetch([{ body: [sticky(11, `${STICKY_MARKER}\nold`)] }]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, fetch });

    expect(result.posting?.action).toBe("would-update");
    expect(result.posting?.commentId).toBe(11);
    expect(calls).toHaveLength(1);
  });

  it("creates the comment when live and none exists", async () => {
    const { fetch, calls } = fakeFetch([
      { body: [] },
      { status: 201, body: { id: 42, html_url: "https://github.com/acme/widgets/pull/7#issuecomment-42" } },
    ]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, dryRun: false, fetch });

    expect(result.posting).toMatchObject({ action: "created", dryRun: false, commentId: 42 });
    expect(calls[1].init.method).toBe("POST");
    expect(calls[1].url).toBe(`${API}/repos/acme/widgets/issues/7/comments`);
    expect(JSON.parse(calls[1].init.body ?? "")).toEqual({ body: result.commentBody });
    expect(calls[1].init.headers.Authorization).toBe("Bearer hunter2");
  });

  it("updates the existing sticky comment when live", async () => {
    const { fetch, calls } = fakeFetch([
      { body: [sticky(11, `${STICKY_MARKER}\nold`)] },
      { body: { id: 11, html_url: "https://github.com/acme/widgets/pull/7#issuecomment-11" } },
    ]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, dryRun: false, fetch });

    expect(result.posting?.action).toBe("updated");
    expect(calls[1].init.method).toBe("PATCH");
    expect(calls[1].url).toBe(`${API}/repos/acme/widgets/issues/comments/11`);
  });

  it("leaves an identical sticky comment unchanged", async () => {
    const { commentBody } = await runPrE2ePipeline({ logText: VITEST_LOG });
    const { fetch, calls } = fakeFetch([{ body: [sticky(11, commentBody)] }]);
    const result = await runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, dryRun: false, fetch });

    expect(result.posting?.action).toBe("unchanged");
    expect(calls).toHaveLength(1);
  });

  it("propagates GitHub API errors", async () => {
    const { fetch } = fakeFetch([{ status: 403, body: { message: "Resource not accessible" } }]);
    await expect(runPrE2ePipeline({ logText: VITEST_LOG, target: TARGET, fetch })).rejects.toThrow(
      /failed with 403/,
    );
  });
});
