// Fetches the logs of failed GitHub Actions jobs for a workflow run through
// the REST API.
//
// Every log is read with a byte cap (per job and across the whole run), so a
// runaway log cannot exhaust memory, and is passed through `redactCiLog`
// before it is returned. The `fetch` implementation is injectable so callers
// and tests can run fully offline. It has zero third-party dependencies.

import { redactCiLog } from "./redact_log.js";

export type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

export const DEFAULT_API_BASE_URL = "https://api.github.com";
export const DEFAULT_MAX_BYTES_PER_JOB = 1024 * 1024;
export const DEFAULT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;
export const FAILED_CONCLUSIONS: readonly string[] = ["failure", "timed_out"];

const JOBS_PER_PAGE = 100;

export interface FetchFailedJobLogsOptions {
  owner: string;
  repo: string;
  runId: number;
  token?: string;
  fetch?: FetchLike;
  apiBaseUrl?: string;
  maxBytesPerJob?: number;
  maxTotalBytes?: number;
}

export interface FailedJobLog {
  jobId: number;
  name: string;
  conclusion: string;
  log: string;
  // Bytes of the raw log that were read, before redaction.
  bytesRead: number;
  truncated: boolean;
  redactionCount: number;
}

export interface FailedJobLogsResult {
  runId: number;
  jobs: FailedJobLog[];
  // Failed jobs whose logs were not fetched because the total cap was spent.
  skippedJobIds: number[];
  totalBytesRead: number;
}

export class CiLogFetchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CiLogFetchError";
  }
}

interface WorkflowJob {
  id: number;
  name: string;
  conclusion: string | null;
}

interface CappedText {
  text: string;
  bytesRead: number;
  truncated: boolean;
}

export async function fetchFailedJobLogs(options: FetchFailedJobLogsOptions): Promise<FailedJobLogsResult> {
  const { owner, repo, runId, token } = options;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
  const maxBytesPerJob = options.maxBytesPerJob ?? DEFAULT_MAX_BYTES_PER_JOB;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  if (!owner || !repo) throw new CiLogFetchError("owner and repo are required");
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new CiLogFetchError(`invalid runId: ${runId}`);
  assertByteCap("maxBytesPerJob", maxBytesPerJob);
  assertByteCap("maxTotalBytes", maxTotalBytes);

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const repoUrl = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const jobs = await listRunJobs(fetchImpl, headers, `${repoUrl}/actions/runs/${runId}/jobs`);
  const failedJobs = jobs
    .filter((job) => job.conclusion !== null && FAILED_CONCLUSIONS.includes(job.conclusion))
    .sort((a, b) => a.id - b.id);

  const result: FailedJobLogsResult = { runId, jobs: [], skippedJobIds: [], totalBytesRead: 0 };
  for (const job of failedJobs) {
    const budget = Math.min(maxBytesPerJob, maxTotalBytes - result.totalBytesRead);
    if (budget <= 0) {
      result.skippedJobIds.push(job.id);
      continue;
    }
    const response = await request(fetchImpl, headers, `${repoUrl}/actions/jobs/${job.id}/logs`);
    const { text, bytesRead, truncated } = await readCappedText(response, budget);
    const { redacted, redactionCount } = redactCiLog(text);
    result.jobs.push({
      jobId: job.id,
      name: job.name,
      conclusion: job.conclusion as string,
      log: redacted,
      bytesRead,
      truncated,
      redactionCount,
    });
    result.totalBytesRead += bytesRead;
  }
  return result;
}

function assertByteCap(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new CiLogFetchError(`invalid ${name}: ${value}`);
}

async function request(fetchImpl: FetchLike, headers: Record<string, string>, url: string): Promise<Response> {
  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    await response.body?.cancel();
    throw new CiLogFetchError(`GET ${url} failed: ${response.status} ${response.statusText}`.trim(), response.status);
  }
  return response;
}

async function listRunJobs(fetchImpl: FetchLike, headers: Record<string, string>, jobsUrl: string): Promise<WorkflowJob[]> {
  const jobs: WorkflowJob[] = [];
  for (let page = 1; ; page += 1) {
    const response = await request(fetchImpl, headers, `${jobsUrl}?filter=latest&per_page=${JOBS_PER_PAGE}&page=${page}`);
    const body = (await response.json()) as { total_count?: number; jobs?: WorkflowJob[] };
    const pageJobs = Array.isArray(body.jobs) ? body.jobs : [];
    jobs.push(...pageJobs);
    if (pageJobs.length < JOBS_PER_PAGE || jobs.length >= (body.total_count ?? 0)) return jobs;
  }
}

// Reads at most `maxBytes` of the body and stops downloading once the cap is
// reached. A truncated log is cut back to its last complete line so that a
// secret split by the cap cannot slip past redaction as an unmatched prefix.
async function readCappedText(response: Response, maxBytes: number): Promise<CappedText> {
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;
  const reader = response.body?.getReader();
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - bytesRead;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        bytesRead += remaining;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      bytesRead += value.byteLength;
    }
  }

  const bytes = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // A multi-byte character split by the cap is always on the dropped last line.
  let text = new TextDecoder().decode(bytes);
  if (truncated) text = text.slice(0, text.lastIndexOf("\n") + 1);
  return { text, bytesRead, truncated };
}
