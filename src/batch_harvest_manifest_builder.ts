// Deterministic JSON manifest for a batch harvest of accepted delivery branches.
//
// Each entry records the repository, branch ref, target base commit, changed
// paths and test status of one branch, plus a short content digest. Entries are
// normalized and sorted so the same set of branches always yields the same
// manifest regardless of input order. A branch listed more than once for the
// same repository is reported as a duplicate; only its first entry in sorted
// order is kept. The module has zero runtime dependencies beyond node:crypto.

import { createHash } from "node:crypto";

export const HARVEST_MANIFEST_SCHEMA_VERSION = "1";

export const HARVEST_TEST_STATUSES = ["passed", "failed", "skipped", "unknown"] as const;

export type HarvestTestStatus = (typeof HARVEST_TEST_STATUSES)[number];

export interface HarvestEntryInput {
  repository: string;
  // Branch name or full ref; a leading "refs/heads/" is dropped.
  branch: string;
  // Commit the branch is harvested onto (7 to 40 hex characters).
  baseCommit: string;
  // Repository-relative paths the branch touches.
  changedPaths: readonly string[];
  testStatus: HarvestTestStatus;
}

export interface HarvestManifestEntry {
  repository: string;
  branch: string;
  baseCommit: string;
  changedPaths: string[];
  testStatus: HarvestTestStatus;
  // First 16 hex characters of the SHA-256 over the entry's other fields.
  digest: string;
}

export interface DuplicateBranch {
  repository: string;
  branch: string;
  // Digests of every entry listed for this branch, sorted.
  digests: string[];
}

export interface HarvestManifest {
  schemaVersion: typeof HARVEST_MANIFEST_SCHEMA_VERSION;
  entryCount: number;
  statusCounts: Record<HarvestTestStatus, number>;
  entries: HarvestManifestEntry[];
  duplicates: DuplicateBranch[];
}

const DIGEST_LENGTH = 16;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;
const BRANCH_PREFIX = "refs/heads/";

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function requireText(value: unknown, field: string, index: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") {
    throw new Error(`Harvest entry ${index}: ${field} must be a non-empty string`);
  }
  return text;
}

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function normalizeBranch(branch: string, index: number): string {
  const name = branch.startsWith(BRANCH_PREFIX) ? branch.slice(BRANCH_PREFIX.length) : branch;
  return requireText(name, "branch", index);
}

function normalizeCommit(commit: string, index: number): string {
  const sha = commit.toLowerCase();
  if (!COMMIT_PATTERN.test(sha)) {
    throw new Error(`Harvest entry ${index}: baseCommit must be 7 to 40 hex characters`);
  }
  return sha;
}

function normalizeStatus(status: unknown, index: number): HarvestTestStatus {
  if (!(HARVEST_TEST_STATUSES as readonly unknown[]).includes(status)) {
    throw new Error(
      `Harvest entry ${index}: testStatus must be one of ${HARVEST_TEST_STATUSES.join(", ")}`,
    );
  }
  return status as HarvestTestStatus;
}

function normalizePaths(paths: unknown, index: number): string[] {
  if (!Array.isArray(paths)) {
    throw new Error(`Harvest entry ${index}: changedPaths must be an array`);
  }
  const normalized = paths.map((path) => normalizePath(requireText(path, "changedPaths", index)));
  return [...new Set(normalized.filter((path) => path !== ""))].sort(compareStrings);
}

function entryDigest(entry: Omit<HarvestManifestEntry, "digest">): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        entry.repository,
        entry.branch,
        entry.baseCommit,
        entry.changedPaths,
        entry.testStatus,
      ]),
    )
    .digest("hex")
    .slice(0, DIGEST_LENGTH);
}

function toManifestEntry(input: HarvestEntryInput, index: number): HarvestManifestEntry {
  const entry = {
    repository: requireText(input.repository, "repository", index),
    branch: normalizeBranch(requireText(input.branch, "branch", index), index),
    baseCommit: normalizeCommit(requireText(input.baseCommit, "baseCommit", index), index),
    changedPaths: normalizePaths(input.changedPaths, index),
    testStatus: normalizeStatus(input.testStatus, index),
  };
  return { ...entry, digest: entryDigest(entry) };
}

function compareEntries(a: HarvestManifestEntry, b: HarvestManifestEntry): number {
  return (
    compareStrings(a.repository, b.repository) ||
    compareStrings(a.branch, b.branch) ||
    compareStrings(a.digest, b.digest)
  );
}

/**
 * Builds the harvest manifest. Throws when an entry is missing a field or has
 * an invalid base commit or test status. Entries are ordered by repository,
 * branch and digest; for a duplicated branch only the first is kept.
 */
export function buildBatchHarvestManifest(inputs: readonly HarvestEntryInput[]): HarvestManifest {
  const sorted = inputs.map(toManifestEntry).sort(compareEntries);

  const entries: HarvestManifestEntry[] = [];
  const duplicates: DuplicateBranch[] = [];
  for (const entry of sorted) {
    const previous = entries[entries.length - 1];
    if (previous?.repository !== entry.repository || previous.branch !== entry.branch) {
      entries.push(entry);
      continue;
    }
    const duplicate = duplicates[duplicates.length - 1];
    if (duplicate?.repository === entry.repository && duplicate.branch === entry.branch) {
      duplicate.digests.push(entry.digest);
    } else {
      duplicates.push({
        repository: entry.repository,
        branch: entry.branch,
        digests: [previous.digest, entry.digest],
      });
    }
  }

  const statusCounts = Object.fromEntries(HARVEST_TEST_STATUSES.map((status) => [status, 0])) as Record<
    HarvestTestStatus,
    number
  >;
  for (const entry of entries) statusCounts[entry.testStatus] += 1;

  return {
    schemaVersion: HARVEST_MANIFEST_SCHEMA_VERSION,
    entryCount: entries.length,
    statusCounts,
    entries,
    duplicates,
  };
}

/** Builds the harvest manifest and serializes it as pretty JSON ending in a newline. */
export function buildHarvestManifest(entries: readonly HarvestEntryInput[]): string {
  return `${JSON.stringify(buildBatchHarvestManifest(entries), null, 2)}\n`;
}
