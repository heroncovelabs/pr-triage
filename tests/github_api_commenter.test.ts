import { describe, expect, it } from "vitest";
import {
  GitHubApiError,
  parseNextLink,
  upsertStickyComment,
  withStickyMarker,
  type FetchInitLike,
  type FetchLike,
  type StickyCommentOptions,
} from "../src/github_api_commenter.js";
import { STICKY_MARKER } from "../src/pr_comment_renderer.js";

const API = "https://api.github.com";
const LIST_URL = `${API}/repos/acme/widgets/issues/7/comments?per_page=100`;
const TOKEN = "hunter2";

interface Reply {
  status?: number;
  body?: unknown;
  link?: string;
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
      statusText: status >= 400 ? "Error" : "OK",
      headers: { get: (name: string) => (name.toLowerCase() === "link" ? reply.link ?? null : null) },
      text: async () => text,
    };
  };
  return { fetch, calls };
}

function options(fetch: FetchLike, overrides: Partial<StickyCommentOptions> = {}): StickyCommentOptions {
  return {
    token: TOKEN,
    owner: "acme",
    repo: "widgets",
    pullNumber: 7,
    body: `${STICKY_MARKER}\n### PR triage: 1 failure`,
    fetch,
    ...overrides,
  };
}

const sticky = (id: number, text = "old", login = "github-actions[bot]") => ({
  id,
  body: `${STICKY_MARKER}\n${text}`,
  user: { login },
  html_url: `https://github.com/acme/widgets/pull/7#issuecomment-${id}`,
});

describe("withStickyMarker", () => {
  it("prepends the marker when missing", () => {
    expect(withStickyMarker("hello")).toBe(`${STICKY_MARKER}\nhello`);
  });

  it("keeps bodies that already start with the marker", () => {
    const body = `  ${STICKY_MARKER}\nhello`;
    expect(withStickyMarker(body)).toBe(body);
  });
});

describe("parseNextLink", () => {
  it("extracts the next page url", () => {
    const header = `<${API}/x?page=2>; rel="next", <${API}/x?page=5>; rel="last"`;
    expect(parseNextLink(header)).toBe(`${API}/x?page=2`);
  });

  it("returns null without a next relation", () => {
    expect(parseNextLink(`<${API}/x?page=1>; rel="prev"`)).toBeNull();
    expect(parseNextLink(null)).toBeNull();
    expect(parseNextLink("")).toBeNull();
  });
});

describe("upsertStickyComment", () => {
  it("defaults to dry-run and only lists comments when none exists", async () => {
    const { fetch, calls } = fakeFetch([{ body: [{ id: 1, body: "lgtm", user: { login: "dev" } }] }]);
    const result = await upsertStickyComment(options(fetch));
    expect(result).toEqual({
      action: "would-create",
      dryRun: true,
      commentId: null,
      url: null,
      body: `${STICKY_MARKER}\n### PR triage: 1 failure`,
    });
    expect(calls.map((c) => c.init.method)).toEqual(["GET"]);
    expect(calls[0].url).toBe(LIST_URL);
  });

  it("reports would-update in dry-run when a sticky comment exists", async () => {
    const { fetch, calls } = fakeFetch([{ body: [sticky(42)] }]);
    const result = await upsertStickyComment(options(fetch));
    expect(result.action).toBe("would-update");
    expect(result.commentId).toBe(42);
    expect(result.url).toBe("https://github.com/acme/widgets/pull/7#issuecomment-42");
    expect(calls).toHaveLength(1);
  });

  it("POSTs a new comment when none exists and dry-run is off", async () => {
    const { fetch, calls } = fakeFetch([
      { body: [] },
      { status: 201, body: { id: 99, html_url: "https://github.com/c/99" } },
    ]);
    const result = await upsertStickyComment(options(fetch, { dryRun: false }));
    expect(result).toMatchObject({ action: "created", dryRun: false, commentId: 99, url: "https://github.com/c/99" });
    expect(calls[1].init.method).toBe("POST");
    expect(calls[1].url).toBe(`${API}/repos/acme/widgets/issues/7/comments`);
    expect(JSON.parse(calls[1].init.body ?? "")).toEqual({ body: `${STICKY_MARKER}\n### PR triage: 1 failure` });
    expect(calls[1].init.headers["Content-Type"]).toBe("application/json");
  });

  it("PATCHes the existing sticky comment when dry-run is off", async () => {
    const { fetch, calls } = fakeFetch([
      { body: [{ id: 1, body: "hi", user: { login: "dev" } }, sticky(42)] },
      { body: { id: 42, html_url: "https://github.com/c/42-new" } },
    ]);
    const result = await upsertStickyComment(options(fetch, { dryRun: false }));
    expect(result).toMatchObject({ action: "updated", commentId: 42, url: "https://github.com/c/42-new" });
    expect(calls[1].init.method).toBe("PATCH");
    expect(calls[1].url).toBe(`${API}/repos/acme/widgets/issues/comments/42`);
  });

  it("skips the PATCH when the body is already identical", async () => {
    const { fetch, calls } = fakeFetch([{ body: [sticky(42, "### PR triage: 1 failure")] }]);
    const result = await upsertStickyComment(options(fetch, { dryRun: false }));
    expect(result.action).toBe("unchanged");
    expect(calls).toHaveLength(1);
  });

  it("prepends the marker to bodies that lack it", async () => {
    const { fetch, calls } = fakeFetch([{ body: [] }, { status: 201, body: { id: 5 } }]);
    const result = await upsertStickyComment(options(fetch, { dryRun: false, body: "plain" }));
    expect(result.body).toBe(`${STICKY_MARKER}\nplain`);
    expect(JSON.parse(calls[1].init.body ?? "").body).toBe(`${STICKY_MARKER}\nplain`);
  });

  it("ignores comments that only quote the marker later in the body", async () => {
    const quoted = { id: 3, body: `see ${STICKY_MARKER}`, user: { login: "dev" } };
    const { fetch } = fakeFetch([{ body: [quoted] }]);
    expect((await upsertStickyComment(options(fetch))).action).toBe("would-create");
  });

  it("only reuses comments by authorLogin when given", async () => {
    const { fetch, calls } = fakeFetch([
      { body: [sticky(10, "old", "someone"), sticky(11, "old", "github-actions[bot]")] },
      { body: { id: 11 } },
    ]);
    const result = await upsertStickyComment(
      options(fetch, { dryRun: false, authorLogin: "github-actions[bot]" }),
    );
    expect(result.commentId).toBe(11);
    expect(calls[1].url).toBe(`${API}/repos/acme/widgets/issues/comments/11`);
  });

  it("sends GitHub auth and version headers", async () => {
    const { fetch, calls } = fakeFetch([{ body: [] }]);
    await upsertStickyComment(options(fetch));
    expect(calls[0].init.headers).toMatchObject({
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pr-triage",
    });
    expect(calls[0].init.body).toBeUndefined();
  });

  it("follows pagination to find a sticky comment on a later page", async () => {
    const page2 = `${API}/repositories/1/issues/7/comments?per_page=100&page=2`;
    const { fetch, calls } = fakeFetch([
      { body: [{ id: 1, body: "a" }], link: `<${page2}>; rel="next", <${page2}>; rel="last"` },
      { body: [sticky(77)] },
      { body: { id: 77 } },
    ]);
    const result = await upsertStickyComment(options(fetch, { dryRun: false }));
    expect(result.commentId).toBe(77);
    expect(calls.map((c) => c.url)).toEqual([
      LIST_URL,
      page2,
      `${API}/repos/acme/widgets/issues/comments/77`,
    ]);
  });

  it("stops paginating at maxPages", async () => {
    const next = `${API}/next`;
    const { fetch, calls } = fakeFetch([
      { body: [], link: `<${next}?p=2>; rel="next"` },
      { body: [], link: `<${next}?p=3>; rel="next"` },
    ]);
    const result = await upsertStickyComment(options(fetch, { maxPages: 2 }));
    expect(result.action).toBe("would-create");
    expect(calls).toHaveLength(2);
  });

  it("does not follow pagination links to another origin", async () => {
    const { fetch, calls } = fakeFetch([{ body: [], link: `<https://evil.example/steal>; rel="next"` }]);
    await upsertStickyComment(options(fetch));
    expect(calls).toHaveLength(1);
  });

  it("supports a custom API url and encodes path segments", async () => {
    const { fetch, calls } = fakeFetch([{ body: [] }]);
    await upsertStickyComment(
      options(fetch, { apiUrl: "https://ghe.example/api/v3/", owner: "my org", repo: "a/b" }),
    );
    expect(calls[0].url).toBe("https://ghe.example/api/v3/repos/my%20org/a%2Fb/issues/7/comments?per_page=100");
  });

  it("throws GitHubApiError with status and detail on failure, without leaking the token", async () => {
    const { fetch } = fakeFetch([{ status: 404, raw: '{"message":"Not Found"}' }]);
    const error = await upsertStickyComment(options(fetch)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    expect((error as GitHubApiError).status).toBe(404);
    expect((error as GitHubApiError).method).toBe("GET");
    expect((error as Error).message).toContain("Not Found");
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("propagates PATCH failures", async () => {
    const { fetch } = fakeFetch([{ body: [sticky(42)] }, { status: 403, raw: "" }]);
    await expect(upsertStickyComment(options(fetch, { dryRun: false }))).rejects.toThrow(
      /PATCH .*comments\/42 failed with 403: Error/,
    );
  });

  it("rejects non-array list responses and invalid JSON", async () => {
    const notArray = fakeFetch([{ body: { message: "weird" } }]);
    await expect(upsertStickyComment(options(notArray.fetch))).rejects.toThrow(/expected an array/);
    const badJson = fakeFetch([{ raw: "<html>" }]);
    await expect(upsertStickyComment(options(badJson.fetch))).rejects.toThrow(/not valid JSON/);
  });

  it("validates inputs before sending any request", async () => {
    const { fetch, calls } = fakeFetch([]);
    await expect(upsertStickyComment(options(fetch, { token: " " }))).rejects.toThrow(/token/);
    await expect(upsertStickyComment(options(fetch, { owner: "" }))).rejects.toThrow(/owner/);
    await expect(upsertStickyComment(options(fetch, { repo: "" }))).rejects.toThrow(/repo/);
    await expect(upsertStickyComment(options(fetch, { pullNumber: 0 }))).rejects.toThrow(/pullNumber/);
    await expect(upsertStickyComment(options(fetch, { pullNumber: 1.5 }))).rejects.toThrow(/pullNumber/);
    await expect(upsertStickyComment(options(fetch, { maxPages: 0 }))).rejects.toThrow(/maxPages/);
    expect(calls).toHaveLength(0);
  });
});
