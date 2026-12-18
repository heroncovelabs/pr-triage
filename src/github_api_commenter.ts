// Posts or updates the sticky PR triage comment through the GitHub REST API.
//
// Zero runtime dependencies: requests go through an injectable `fetch`
// (defaulting to the global one). Runs are dry by default: the existing
// comments are still listed (read-only) so the planned action can be
// reported, but nothing is created or edited unless `dryRun: false` is passed.

import { STICKY_MARKER, findPriorComment, type PrComment } from "./pr_comment_renderer.js";

export const DEFAULT_API_URL = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";

const PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 10;
const ERROR_BODY_MAX_LENGTH = 200;

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface FetchInitLike {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<FetchResponseLike>;

export interface StickyCommentOptions {
  token: string;
  owner: string;
  repo: string;
  pullNumber: number;
  /** Comment body; the sticky marker is prepended when missing. */
  body: string;
  /** Defaults to true: no POST or PATCH is sent. */
  dryRun?: boolean;
  fetch?: FetchLike;
  /** Defaults to `https://api.github.com`; set for GitHub Enterprise Server. */
  apiUrl?: string;
  /** Only reuse comments authored by this login (e.g. "github-actions[bot]"). */
  authorLogin?: string;
  /** Upper bound on comment pages (100 comments each) scanned for the marker. */
  maxPages?: number;
}

export type StickyCommentAction =
  | "created"
  | "updated"
  | "unchanged"
  | "would-create"
  | "would-update";

export interface StickyCommentResult {
  action: StickyCommentAction;
  dryRun: boolean;
  /** Id of the comment that was (or would be) edited; null for creations in dry-run. */
  commentId: number | string | null;
  /** Web URL of the comment when known. */
  url: string | null;
  /** The body that was (or would be) sent, marker included. */
  body: string;
}

export class GitHubApiError extends Error {
  constructor(
    readonly method: string,
    readonly url: string,
    readonly status: number,
    detail: string,
  ) {
    super(`GitHub API ${method} ${url} failed with ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "GitHubApiError";
  }
}

interface ApiComment extends PrComment {
  html_url?: string | null;
}

export function withStickyMarker(body: string): string {
  return body.trimStart().startsWith(STICKY_MARKER) ? body : `${STICKY_MARKER}\n${body}`;
}

// Returns the `rel="next"` target of a GitHub `Link` header, if any.
export function parseNextLink(header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (match) return match[1];
  }
  return null;
}

function requireText(name: string, value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

class GitHubClient {
  private readonly origin: string;

  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly fetchImpl: FetchLike,
  ) {
    this.origin = new URL(apiUrl).origin;
  }

  url(path: string): string {
    return `${this.apiUrl}${path}`;
  }

  // Pagination links come from the server; never send the token elsewhere.
  isSameOrigin(url: string): boolean {
    try {
      return new URL(url).origin === this.origin;
    } catch {
      return false;
    }
  }

  async request(
    method: string,
    url: string,
    payload?: unknown,
  ): Promise<{ data: unknown; link: string | null }> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.token}`,
      "User-Agent": "pr-triage",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    };
    const init: FetchInitLike = { method, headers };
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(payload);
    }

    const response = await this.fetchImpl(url, init);
    const text = await response.text();
    if (!response.ok) {
      const detail = (text.trim() || response.statusText || "").slice(0, ERROR_BODY_MAX_LENGTH);
      throw new GitHubApiError(method, url, response.status, detail);
    }
    let data: unknown = null;
    if (text.trim() !== "") {
      try {
        data = JSON.parse(text);
      } catch {
        throw new GitHubApiError(method, url, response.status, "response is not valid JSON");
      }
    }
    return { data, link: response.headers.get("link") };
  }
}

async function listComments(
  client: GitHubClient,
  firstUrl: string,
  maxPages: number,
): Promise<ApiComment[]> {
  const comments: ApiComment[] = [];
  let url: string | null = firstUrl;
  for (let page = 0; url !== null && page < maxPages; page++) {
    const { data, link } = await client.request("GET", url);
    if (!Array.isArray(data)) {
      throw new GitHubApiError("GET", url, 200, "expected an array of comments");
    }
    comments.push(...(data as ApiComment[]));
    const next = parseNextLink(link);
    url = next !== null && client.isSameOrigin(next) ? next : null;
  }
  return comments;
}

function htmlUrl(data: unknown): string | null {
  const value = (data as ApiComment | null)?.html_url;
  return typeof value === "string" ? value : null;
}

export async function upsertStickyComment(options: StickyCommentOptions): Promise<StickyCommentResult> {
  const owner = encodeURIComponent(requireText("owner", options.owner));
  const repo = encodeURIComponent(requireText("repo", options.repo));
  const token = requireText("token", options.token);
  if (!Number.isInteger(options.pullNumber) || options.pullNumber < 1) {
    throw new TypeError("pullNumber must be a positive integer");
  }
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new TypeError("maxPages must be a positive integer");
  }
  const fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof fetchImpl !== "function") {
    throw new TypeError("no fetch implementation available; pass options.fetch");
  }

  const dryRun = options.dryRun ?? true;
  const body = withStickyMarker(options.body);
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const client = new GitHubClient(apiUrl, token, fetchImpl);
  const issuePath = `/repos/${owner}/${repo}/issues`;

  const comments = await listComments(
    client,
    client.url(`${issuePath}/${options.pullNumber}/comments?per_page=${PER_PAGE}`),
    maxPages,
  );
  const prior = findPriorComment(comments, { authorLogin: options.authorLogin }) as ApiComment | null;

  if (prior !== null) {
    const result = { dryRun, commentId: prior.id, url: htmlUrl(prior), body };
    if (prior.body === body) return { ...result, action: "unchanged" };
    if (dryRun) return { ...result, action: "would-update" };
    const commentUrl = client.url(`${issuePath}/comments/${encodeURIComponent(String(prior.id))}`);
    const { data } = await client.request("PATCH", commentUrl, { body });
    return { ...result, action: "updated", url: htmlUrl(data) ?? result.url };
  }

  if (dryRun) return { action: "would-create", dryRun, commentId: null, url: null, body };
  const { data } = await client.request("POST", client.url(`${issuePath}/${options.pullNumber}/comments`), {
    body,
  });
  const id = (data as ApiComment | null)?.id;
  return {
    action: "created",
    dryRun,
    commentId: typeof id === "number" || typeof id === "string" ? id : null,
    url: htmlUrl(data),
    body,
  };
}
