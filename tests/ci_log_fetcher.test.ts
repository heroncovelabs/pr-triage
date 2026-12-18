import { describe, expect, it } from "vitest";
import { CiLogFetchError, type FetchLike, fetchFailedJobLogs } from "../src/ci_log_fetcher.js";
import { REDACTED } from "../src/redact_log.js";

// Secret-shaped values are assembled from parts so that no realistic
// credential literal appears in the source.
const GITHUB_PAT = "gh" + "p_" + "a1B2".repeat(9);
const API = "https://api.github.com/repos/octo/app/actions";
const JOBS_QUERY = "?filter=latest&per_page=100&page=";

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
}

interface Call {
  url: string;
  headers: Record<string, string>;
}

function jobsResponse(jobs: Job[], totalCount = jobs.length): Response {
  return Response.json({ total_count: totalCount, jobs });
}

// Builds an offline fetch that serves canned responses by URL and records calls.
function fakeFetch(routes: Record<string, () => Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const route = routes[url];
    return route ? route() : new Response("not found", { status: 404, statusText: "Not Found" });
  };
  return { fetch, calls };
}

function chunkedResponse(chunks: string[]): { response: Response; pulled: () => number } {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
      else controller.close();
    },
  });
  return { response: new Response(stream), pulled: () => index };
}

describe("fetchFailedJobLogs", () => {
  it("fetches and redacts logs of failed jobs only, ordered by job id", async () => {
    const { fetch, calls } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () =>
        jobsResponse([
          { id: 30, name: "lint", conclusion: "timed_out" },
          { id: 10, name: "build", conclusion: "success" },
          { id: 20, name: "test", conclusion: "failure" },
          { id: 40, name: "deploy", conclusion: "skipped" },
          { id: 50, name: "e2e", conclusion: null },
        ]),
      [`${API}/jobs/20/logs`]: () => new Response(`FAIL tests/a.test.ts\ntoken=${GITHUB_PAT}\n`),
      [`${API}/jobs/30/logs`]: () => new Response("Error: The operation was canceled.\n"),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, token: "hunter2", fetch });

    expect(result).toEqual({
      runId: 7,
      jobs: [
        {
          jobId: 20,
          name: "test",
          conclusion: "failure",
          log: `FAIL tests/a.test.ts\ntoken=${REDACTED}\n`,
          bytesRead: 21 + 6 + GITHUB_PAT.length + 1,
          truncated: false,
          redactionCount: 1,
        },
        {
          jobId: 30,
          name: "lint",
          conclusion: "timed_out",
          log: "Error: The operation was canceled.\n",
          bytesRead: 35,
          truncated: false,
          redactionCount: 0,
        },
      ],
      skippedJobIds: [],
      totalBytesRead: 21 + 6 + GITHUB_PAT.length + 1 + 35,
    });
    expect(calls.map((call) => call.url)).toEqual([
      `${API}/runs/7/jobs${JOBS_QUERY}1`,
      `${API}/jobs/20/logs`,
      `${API}/jobs/30/logs`,
    ]);
  });

  it("sends GitHub API headers and the token as a Bearer credential", async () => {
    const { fetch, calls } = fakeFetch({ [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([]) });

    await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, token: "hunter2", fetch });

    expect(calls[0].headers).toEqual({
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: "Bearer hunter2",
    });
  });

  it("omits the Authorization header without a token", async () => {
    const { fetch, calls } = fakeFetch({ [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([]) });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch });

    expect(result).toEqual({ runId: 7, jobs: [], skippedJobIds: [], totalBytesRead: 0 });
    expect(calls[0].headers).not.toHaveProperty("Authorization");
  });

  it("honours a custom API base URL and encodes owner and repo", async () => {
    const { fetch, calls } = fakeFetch({
      [`https://ghe.example.com/api/v3/repos/my%20org/a%2Fb/actions/runs/1/jobs${JOBS_QUERY}1`]: () => jobsResponse([]),
    });

    await fetchFailedJobLogs({
      owner: "my org",
      repo: "a/b",
      runId: 1,
      fetch,
      apiBaseUrl: "https://ghe.example.com/api/v3/",
    });

    expect(calls).toHaveLength(1);
  });

  it("paginates the jobs list until total_count is reached", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `job ${i + 1}`, conclusion: "success" }));
    const { fetch, calls } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse(firstPage, 101),
      [`${API}/runs/7/jobs${JOBS_QUERY}2`]: () => jobsResponse([{ id: 101, name: "last", conclusion: "failure" }], 101),
      [`${API}/jobs/101/logs`]: () => new Response("boom\n"),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch });

    expect(result.jobs.map((job) => job.jobId)).toEqual([101]);
    expect(calls).toHaveLength(3);
  });

  it("truncates a log at the per-job cap and cuts back to the last full line", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => new Response(`line one\nsecret ${GITHUB_PAT}\n`),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch, maxBytesPerJob: 30 });

    expect(result.jobs[0]).toMatchObject({ log: "line one\n", bytesRead: 30, truncated: true });
    expect(result.jobs[0].log).not.toContain(GITHUB_PAT.slice(0, 10));
  });

  it("does not mark a log that exactly fits the cap as truncated", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => new Response("12345"),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch, maxBytesPerJob: 5 });

    expect(result.jobs[0]).toMatchObject({ log: "12345", bytesRead: 5, truncated: false });
  });

  it("stops downloading a streamed log once the cap is reached", async () => {
    const { response, pulled } = chunkedResponse(["aaaa\n", "bbbb\n", "cccc\n", "dddd\n"]);
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => response,
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch, maxBytesPerJob: 7 });

    expect(result.jobs[0]).toMatchObject({ log: "aaaa\n", bytesRead: 7, truncated: true });
    expect(pulled()).toBeLessThan(4);
  });

  it("never splits a multi-byte character at the cap", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => new Response("ok\néé\n"),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch, maxBytesPerJob: 4 });

    expect(result.jobs[0].log).toBe("ok\n");
    expect(result.jobs[0].log).not.toContain("�");
  });

  it("shares the total cap across jobs and skips jobs once it is spent", async () => {
    const { fetch, calls } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () =>
        jobsResponse([
          { id: 1, name: "a", conclusion: "failure" },
          { id: 2, name: "b", conclusion: "failure" },
          { id: 3, name: "c", conclusion: "failure" },
        ]),
      [`${API}/jobs/1/logs`]: () => new Response("0123456789\n"),
      [`${API}/jobs/2/logs`]: () => new Response("abcdefghij\n"),
      [`${API}/jobs/3/logs`]: () => new Response("never read\n"),
    });

    const result = await fetchFailedJobLogs({
      owner: "octo",
      repo: "app",
      runId: 7,
      fetch,
      maxBytesPerJob: 100,
      maxTotalBytes: 15,
    });

    expect(result.jobs.map((job) => [job.jobId, job.bytesRead, job.truncated])).toEqual([
      [1, 11, false],
      [2, 4, true],
    ]);
    expect(result.jobs[1].log).toBe("");
    expect(result.skippedJobIds).toEqual([3]);
    expect(result.totalBytesRead).toBe(15);
    expect(calls.map((call) => call.url)).not.toContain(`${API}/jobs/3/logs`);
  });

  it("handles an empty log body", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => new Response(null),
    });

    const result = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch });

    expect(result.jobs[0]).toMatchObject({ log: "", bytesRead: 0, truncated: false, redactionCount: 0 });
  });

  it("throws a CiLogFetchError with the status when the jobs request fails", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => new Response("", { status: 401, statusText: "Unauthorized" }),
    });

    const error = await fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CiLogFetchError);
    expect(error).toMatchObject({ status: 401, message: `GET ${API}/runs/7/jobs${JOBS_QUERY}1 failed: 401 Unauthorized` });
  });

  it("throws when a job log is gone", async () => {
    const { fetch } = fakeFetch({
      [`${API}/runs/7/jobs${JOBS_QUERY}1`]: () => jobsResponse([{ id: 1, name: "test", conclusion: "failure" }]),
      [`${API}/jobs/1/logs`]: () => new Response("", { status: 410, statusText: "Gone" }),
    });

    await expect(fetchFailedJobLogs({ owner: "octo", repo: "app", runId: 7, fetch })).rejects.toMatchObject({
      name: "CiLogFetchError",
      status: 410,
    });
  });

  it("rejects invalid arguments before any request", async () => {
    const { fetch, calls } = fakeFetch({});
    const base = { owner: "octo", repo: "app", runId: 7, fetch };

    await expect(fetchFailedJobLogs({ ...base, owner: "" })).rejects.toThrow("owner and repo are required");
    await expect(fetchFailedJobLogs({ ...base, runId: 0 })).rejects.toThrow("invalid runId: 0");
    await expect(fetchFailedJobLogs({ ...base, runId: 1.5 })).rejects.toThrow("invalid runId: 1.5");
    await expect(fetchFailedJobLogs({ ...base, maxBytesPerJob: -1 })).rejects.toThrow("invalid maxBytesPerJob: -1");
    await expect(fetchFailedJobLogs({ ...base, maxTotalBytes: Number.NaN })).rejects.toThrow("invalid maxTotalBytes: NaN");
    expect(calls).toHaveLength(0);
  });
});
