import { describe, expect, it } from "vitest";
import type { AnnotationFailureRecord } from "../src/annotations.js";
import { GitHubApiError, type FetchInitLike, type FetchLike } from "../src/github_api_commenter.js";
import {
  buildCheckRunPayload,
  deriveConclusion,
  MAX_OUTPUT_LENGTH,
  postCheckRun,
  type PostCheckRunOptions,
} from "../src/github_checks_reporter.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TOKEN = "hunter2";
const CREATE_URL = "https://api.github.com/repos/acme/widgets/check-runs";

interface Reply {
  status?: number;
  body?: unknown;
  raw?: string;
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
    const text = reply.raw ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => text,
    };
  };
  return { fetch, calls };
}

function bodyOf(call: Call): any {
  return JSON.parse(call.init.body ?? "null");
}

function options(overrides: Partial<PostCheckRunOptions> = {}): PostCheckRunOptions {
  return { token: TOKEN, owner: "acme", repo: "widgets", ...overrides };
}

function manyFailures(count: number): AnnotationFailureRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    category: "code_regression",
    file: "src/a.ts",
    line: i + 1,
    message: `failure ${i + 1}`,
  }));
}

const FAILURES: AnnotationFailureRecord[] = [
  { category: "infra_flake", file: "tests/net.test.ts", line: 3, message: "ECONNRESET" },
  { category: "code_regression", file: "src/b.ts", line: 12, endLine: 14, testName: "adds", message: "expected 2" },
];

describe("deriveConclusion", () => {
  it("is success without failures", () => {
    expect(deriveConclusion([])).toBe("success");
  });

  it("is failure when any failure is caused by the change", () => {
    expect(deriveConclusion(FAILURES)).toBe("failure");
  });

  it("is neutral when every failure is environmental or unknown", () => {
    expect(deriveConclusion([{ category: "infra_flake", message: "x" }, { message: "y" }])).toBe("neutral");
  });

  it("honours explicit levels over categories", () => {
    expect(deriveConclusion([{ category: "code_regression", level: "warning", message: "x" }])).toBe("neutral");
    expect(deriveConclusion([{ category: "infra_flake", level: "failure", message: "x" }])).toBe("failure");
  });

  it("counts failures that have no file", () => {
    expect(deriveConclusion([{ category: "type_or_lint", message: "no file" }])).toBe("failure");
  });
});

describe("buildCheckRunPayload", () => {
  it("builds a completed check run with sorted inline annotations", () => {
    const payload = buildCheckRunPayload(FAILURES, { headSha: SHA });
    expect(payload).toEqual({
      name: "pr-triage",
      head_sha: SHA,
      status: "completed",
      conclusion: "failure",
      output: {
        title: "2 CI failures",
        summary: "Found 1 failure and 1 warning; 2 annotations attached.",
        annotations: [
          {
            path: "src/b.ts",
            start_line: 12,
            end_line: 14,
            annotation_level: "failure",
            title: "adds",
            message: "expected 2",
          },
          {
            path: "tests/net.test.ts",
            start_line: 3,
            end_line: 3,
            annotation_level: "warning",
            title: "CI failure",
            message: "ECONNRESET",
          },
        ],
      },
    });
  });

  it("is independent of input order", () => {
    const reversed = [...FAILURES].reverse();
    expect(buildCheckRunPayload(reversed, { headSha: SHA })).toEqual(buildCheckRunPayload(FAILURES, { headSha: SHA }));
  });

  it("reports success with no annotations for an empty run", () => {
    const payload = buildCheckRunPayload([], { headSha: SHA });
    expect(payload.conclusion).toBe("success");
    expect(payload.output).toEqual({
      title: "No CI failures",
      summary: "No CI failures were found.",
      annotations: [],
    });
  });

  it("skips unsafe paths but still reflects them in the conclusion and summary", () => {
    const payload = buildCheckRunPayload(
      [
        { category: "code_regression", file: "../etc/passwd", line: 1, message: "escape" },
        { category: "code_regression", file: "/abs/path.ts", message: "absolute" },
      ],
      { headSha: SHA },
    );
    expect(payload.conclusion).toBe("failure");
    expect(payload.output.annotations).toEqual([]);
    expect(payload.output.summary).toBe("Found 2 failures and 0 warnings; 0 annotations attached.");
  });

  it("applies optional fields and overrides", () => {
    const payload = buildCheckRunPayload(FAILURES, {
      headSha: ` ${SHA} `,
      name: "triage",
      title: "Custom title",
      summary: "Custom summary",
      text: "## Details",
      conclusion: "neutral",
      completedAt: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
      detailsUrl: "https://ci.example.com/run/1",
      externalId: "run-1",
    });
    expect(payload.name).toBe("triage");
    expect(payload.head_sha).toBe(SHA);
    expect(payload.conclusion).toBe("neutral");
    expect(payload.completed_at).toBe("2026-01-02T03:04:05.000Z");
    expect(payload.details_url).toBe("https://ci.example.com/run/1");
    expect(payload.external_id).toBe("run-1");
    expect(payload.output.title).toBe("Custom title");
    expect(payload.output.summary).toBe("Custom summary");
    expect(payload.output.text).toBe("## Details");
  });

  it("omits optional fields when not given or blank", () => {
    const payload = buildCheckRunPayload([], { headSha: SHA, text: "   ", title: " ", name: "" });
    expect(payload).not.toHaveProperty("completed_at");
    expect(payload).not.toHaveProperty("details_url");
    expect(payload).not.toHaveProperty("external_id");
    expect(payload.output).not.toHaveProperty("text");
    expect(payload.output.title).toBe("No CI failures");
    expect(payload.name).toBe("pr-triage");
  });

  it("normalizes ISO string timestamps and rejects invalid ones", () => {
    expect(buildCheckRunPayload([], { headSha: SHA, completedAt: "2026-05-01T00:00:00Z" }).completed_at).toBe(
      "2026-05-01T00:00:00.000Z",
    );
    expect(() => buildCheckRunPayload([], { headSha: SHA, completedAt: "not a date" })).toThrow(RangeError);
  });

  it("requires a head sha", () => {
    expect(() => buildCheckRunPayload([], { headSha: "  " })).toThrow(TypeError);
  });

  it("truncates oversized output text", () => {
    const payload = buildCheckRunPayload([], { headSha: SHA, text: "x".repeat(MAX_OUTPUT_LENGTH + 10) });
    expect(payload.output.text).toHaveLength(MAX_OUTPUT_LENGTH);
    expect(payload.output.text?.endsWith("…")).toBe(true);
  });

  it("caps annotations at 50 by default with a truncation notice", () => {
    const annotations = buildCheckRunPayload(manyFailures(60), { headSha: SHA }).output.annotations;
    expect(annotations).toHaveLength(50);
    expect(annotations[49]).toMatchObject({ annotation_level: "notice", title: "Annotations truncated" });
  });

  it("honours a larger maxAnnotations", () => {
    const annotations = buildCheckRunPayload(manyFailures(120), { headSha: SHA, maxAnnotations: 200 }).output
      .annotations;
    expect(annotations).toHaveLength(120);
  });
});

describe("postCheckRun", () => {
  const payload = buildCheckRunPayload(FAILURES, { headSha: SHA });

  it("is a dry run by default and sends nothing", async () => {
    const { fetch, calls } = fakeFetch([]);
    const result = await postCheckRun(payload, options({ fetch }));
    expect(calls).toEqual([]);
    expect(result).toEqual({
      action: "would-create",
      dryRun: true,
      checkRunId: null,
      url: null,
      requests: 1,
      payload,
    });
  });

  it("does not need a fetch implementation in dry-run", async () => {
    const result = await postCheckRun(payload, options({ fetch: undefined }));
    expect(result.action).toBe("would-create");
  });

  it("creates the check run with authenticated JSON", async () => {
    const { fetch, calls } = fakeFetch([
      { status: 201, body: { id: 42, html_url: "https://github.com/acme/widgets/runs/42" } },
    ]);
    const result = await postCheckRun(payload, options({ fetch, dryRun: false }));
    expect(result).toEqual({
      action: "created",
      dryRun: false,
      checkRunId: 42,
      url: "https://github.com/acme/widgets/runs/42",
      requests: 1,
      payload,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(CREATE_URL);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toMatchObject({
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    });
    expect(bodyOf(calls[0])).toEqual(payload);
  });

  it("appends annotations beyond 50 with PATCH requests", async () => {
    const big = buildCheckRunPayload(manyFailures(120), { headSha: SHA, maxAnnotations: 120 });
    const { fetch, calls } = fakeFetch([{ status: 201, body: { id: 7 } }, { body: { id: 7 } }, { body: { id: 7 } }]);
    const result = await postCheckRun(big, options({ fetch, dryRun: false }));
    expect(result.requests).toBe(3);
    expect(result.url).toBeNull();
    expect(calls.map((call) => call.init.method)).toEqual(["POST", "PATCH", "PATCH"]);
    expect(calls[1].url).toBe(`${CREATE_URL}/7`);
    const batches = calls.map((call) => bodyOf(call).output.annotations);
    expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(batches.flat()).toEqual(big.output.annotations);
    expect(bodyOf(calls[1]).output.title).toBe(big.output.title);
    expect(bodyOf(calls[1]).output.summary).toBe(big.output.summary);
  });

  it("reports the planned request count in dry-run", async () => {
    const big = buildCheckRunPayload(manyFailures(101), { headSha: SHA, maxAnnotations: 101 });
    expect((await postCheckRun(big, options())).requests).toBe(3);
  });

  it("uses a custom API url and encodes owner and repo", async () => {
    const { fetch, calls } = fakeFetch([{ status: 201, body: { id: 1 } }]);
    await postCheckRun(
      payload,
      options({ fetch, dryRun: false, owner: "my org", repo: "a/b", apiUrl: "https://ghe.example.com/api/v3/" }),
    );
    expect(calls[0].url).toBe("https://ghe.example.com/api/v3/repos/my%20org/a%2Fb/check-runs");
  });

  it("throws GitHubApiError on HTTP failures", async () => {
    const { fetch } = fakeFetch([{ status: 422, raw: '{"message":"Validation Failed"}' }]);
    const error = await postCheckRun(payload, options({ fetch, dryRun: false })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    expect((error as GitHubApiError).status).toBe(422);
    expect((error as Error).message).toContain("Validation Failed");
  });

  it("throws on invalid JSON or a missing id", async () => {
    const invalid = fakeFetch([{ status: 201, raw: "<html>" }]);
    await expect(postCheckRun(payload, options({ fetch: invalid.fetch, dryRun: false }))).rejects.toThrow(
      "not valid JSON",
    );
    const missing = fakeFetch([{ status: 201, body: {} }]);
    await expect(postCheckRun(payload, options({ fetch: missing.fetch, dryRun: false }))).rejects.toThrow(
      "no numeric check run id",
    );
  });

  it("validates required options", async () => {
    await expect(postCheckRun(payload, options({ token: "" }))).rejects.toThrow(TypeError);
    await expect(postCheckRun(payload, options({ owner: " " }))).rejects.toThrow(TypeError);
    await expect(postCheckRun(payload, options({ repo: "" }))).rejects.toThrow(TypeError);
  });
});
