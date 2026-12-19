// Builds and posts GitHub Checks API `check-run` payloads for triaged CI
// failures, with inline file/line annotations and a derived conclusion.
//
// Zero runtime dependencies: payloads are deterministic (no clock reads; pass
// `completedAt` to stamp one) and requests go through an injectable `fetch`
// (defaulting to the global one). Posting is dry by default: nothing is sent
// unless `dryRun: false` is passed. The Checks API accepts at most 50
// annotations per request, so larger sets are created with the first batch and
// the rest are appended with follow-up PATCH requests.

import {
  buildCheckRunAnnotations,
  DEFAULT_MAX_ANNOTATIONS,
  type AnnotationFailureRecord,
  type CheckRunAnnotation,
} from "./annotations.js";
import {
  DEFAULT_API_URL,
  GITHUB_API_VERSION,
  GitHubApiError,
  type FetchInitLike,
  type FetchLike,
} from "./github_api_commenter.js";

export type CheckRunConclusion = "success" | "failure" | "neutral";

export interface CheckRunOutput {
  title: string;
  summary: string;
  text?: string;
  annotations: CheckRunAnnotation[];
}

export interface CheckRunPayload {
  name: string;
  head_sha: string;
  status: "completed";
  conclusion: CheckRunConclusion;
  completed_at?: string;
  details_url?: string;
  external_id?: string;
  output: CheckRunOutput;
}

export interface BuildCheckRunPayloadOptions {
  /** Commit the check run is attached to. */
  headSha: string;
  /** Defaults to `pr-triage`. */
  name?: string;
  /** Defaults to a failure count, e.g. "2 CI failures". */
  title?: string;
  /** Defaults to a one-line count of failures and warnings. */
  summary?: string;
  /** Optional Markdown details shown below the summary. */
  text?: string;
  /** Overrides the conclusion derived from the failures. */
  conclusion?: CheckRunConclusion;
  completedAt?: Date | string;
  detailsUrl?: string;
  externalId?: string;
  /** Upper bound on annotations, including the truncation notice. Defaults to 50. */
  maxAnnotations?: number;
}

export interface PostCheckRunOptions {
  token: string;
  owner: string;
  repo: string;
  /** Defaults to true: no request is sent. */
  dryRun?: boolean;
  fetch?: FetchLike;
  /** Defaults to `https://api.github.com`; set for GitHub Enterprise Server. */
  apiUrl?: string;
}

export interface PostCheckRunResult {
  action: "created" | "would-create";
  dryRun: boolean;
  /** Id of the created check run; null in dry-run. */
  checkRunId: number | null;
  /** Web URL of the created check run when known. */
  url: string | null;
  /** Number of requests that were (or would be) sent. */
  requests: number;
  payload: CheckRunPayload;
}

export const DEFAULT_CHECK_NAME = "pr-triage";
/** The Checks API accepts at most this many annotations per request. */
export const ANNOTATIONS_PER_REQUEST = 50;
/** The Checks API rejects output titles, summaries and texts longer than this. */
export const MAX_OUTPUT_LENGTH = 65535;

const ERROR_BODY_MAX_LENGTH = 200;
const ELLIPSIS = "…";

// Same rule as the annotation levels: failures caused by the change fail the
// check, environmental or unknown ones only make it neutral.
const FAILURE_CATEGORIES: ReadonlySet<string> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

function requireText(name: string, value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

// Cuts `text` to at most `length` code units (ellipsis included) without
// splitting a surrogate pair.
function truncate(text: string, length: number): string {
  if (text.length <= length) return text;
  const sliced = text.slice(0, length - ELLIPSIS.length);
  const last = sliced.charCodeAt(sliced.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced) + ELLIPSIS;
}

function isFailureLevel(failure: AnnotationFailureRecord): boolean {
  if (failure.level !== undefined) return failure.level === "failure";
  return FAILURE_CATEGORIES.has(failure.category ?? "");
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Derives the check conclusion: `success` without failures, `failure` when any
 * failure is caused by the change, `neutral` when all are warnings or notices.
 * Failures without a file still count, even though they cannot be annotated.
 */
export function deriveConclusion(failures: readonly AnnotationFailureRecord[]): CheckRunConclusion {
  if (failures.length === 0) return "success";
  return failures.some(isFailureLevel) ? "failure" : "neutral";
}

function defaultTitle(failures: readonly AnnotationFailureRecord[]): string {
  return failures.length === 0 ? "No CI failures" : plural(failures.length, "CI failure");
}

function defaultSummary(failures: readonly AnnotationFailureRecord[], annotated: number): string {
  if (failures.length === 0) return "No CI failures were found.";
  const failing = failures.filter(isFailureLevel).length;
  return (
    `Found ${plural(failing, "failure")} and ${plural(failures.length - failing, "warning")}; ` +
    `${plural(annotated, "annotation")} attached.`
  );
}

function toTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`completedAt is not a valid date: ${String(value)}`);
  return date.toISOString();
}

export function buildCheckRunPayload(
  failures: readonly AnnotationFailureRecord[],
  options: BuildCheckRunPayloadOptions,
): CheckRunPayload {
  const annotations = buildCheckRunAnnotations(failures, {
    maxAnnotations: options.maxAnnotations ?? DEFAULT_MAX_ANNOTATIONS,
  });
  const output: CheckRunOutput = {
    title: truncate(options.title?.trim() || defaultTitle(failures), MAX_OUTPUT_LENGTH),
    summary: truncate(options.summary?.trim() || defaultSummary(failures, annotations.length), MAX_OUTPUT_LENGTH),
    annotations,
  };
  if (options.text !== undefined && options.text.trim() !== "") {
    output.text = truncate(options.text, MAX_OUTPUT_LENGTH);
  }

  const payload: CheckRunPayload = {
    name: options.name?.trim() || DEFAULT_CHECK_NAME,
    head_sha: requireText("headSha", options.headSha),
    status: "completed",
    conclusion: options.conclusion ?? deriveConclusion(failures),
    output,
  };
  if (options.completedAt !== undefined) payload.completed_at = toTimestamp(options.completedAt);
  if (options.detailsUrl !== undefined) payload.details_url = options.detailsUrl;
  if (options.externalId !== undefined) payload.external_id = options.externalId;
  return payload;
}

// Splits annotations into request-sized batches; always at least one (possibly empty).
function batchAnnotations(annotations: readonly CheckRunAnnotation[]): CheckRunAnnotation[][] {
  const batches: CheckRunAnnotation[][] = [];
  for (let start = 0; start < annotations.length; start += ANNOTATIONS_PER_REQUEST) {
    batches.push(annotations.slice(start, start + ANNOTATIONS_PER_REQUEST));
  }
  return batches.length > 0 ? batches : [[]];
}

async function request(
  fetchImpl: FetchLike,
  token: string,
  method: string,
  url: string,
  payload: unknown,
): Promise<unknown> {
  const init: FetchInitLike = {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "pr-triage",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    },
    body: JSON.stringify(payload),
  };
  const response = await fetchImpl(url, init);
  const text = await response.text();
  if (!response.ok) {
    const detail = (text.trim() || response.statusText || "").slice(0, ERROR_BODY_MAX_LENGTH);
    throw new GitHubApiError(method, url, response.status, detail);
  }
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new GitHubApiError(method, url, response.status, "response is not valid JSON");
  }
}

/**
 * Creates the check run. Annotations beyond the first 50 are appended with
 * PATCH requests carrying the same output title and summary.
 */
export async function postCheckRun(
  payload: CheckRunPayload,
  options: PostCheckRunOptions,
): Promise<PostCheckRunResult> {
  const owner = encodeURIComponent(requireText("owner", options.owner));
  const repo = encodeURIComponent(requireText("repo", options.repo));
  const token = requireText("token", options.token);
  const dryRun = options.dryRun ?? true;
  const [first, ...rest] = batchAnnotations(payload.output.annotations);
  const requests = 1 + rest.length;

  if (dryRun) return { action: "would-create", dryRun, checkRunId: null, url: null, requests, payload };

  const fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof fetchImpl !== "function") {
    throw new TypeError("no fetch implementation available; pass options.fetch");
  }
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const createUrl = `${apiUrl}/repos/${owner}/${repo}/check-runs`;

  const created = (await request(fetchImpl, token, "POST", createUrl, {
    ...payload,
    output: { ...payload.output, annotations: first },
  })) as { id?: unknown; html_url?: unknown } | null;
  const id = created?.id;
  if (typeof id !== "number") {
    throw new GitHubApiError("POST", createUrl, 201, "response has no numeric check run id");
  }

  for (const batch of rest) {
    await request(fetchImpl, token, "PATCH", `${createUrl}/${id}`, {
      output: { ...payload.output, annotations: batch },
    });
  }

  const url = created?.html_url;
  return {
    action: "created",
    dryRun,
    checkRunId: id,
    url: typeof url === "string" ? url : null,
    requests,
    payload,
  };
}
