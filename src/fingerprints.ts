// Deterministic historical flake fingerprint tracker. Uses only Node built-in
// crypto; no network access and no external runtime dependencies.
import { createHash } from "node:crypto";

export interface CurrentFailure {
  testName: string;
  message: string;
}

export interface HistoricalFailure extends CurrentFailure {
  prId: string;
}

export interface KnownFlake {
  fingerprint: string;
  testName: string;
  // Distinct PRs in history where this exact fingerprint failed, sorted.
  prIds: string[];
}

export const MIN_DISTINCT_PRS = 2;

const ISO_TIMESTAMP =
  /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/gi;
const CLOCK_TIME = /\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_ADDRESS = /\b0x[0-9a-f]+\b/gi;
const LINE_COLUMN = /:\d+(?::\d+)?\b/g;
const LINE_WORD = /\bline\s+\d+\b/gi;
const WHITESPACE = /\s+/g;

function normalizeVolatile(text: string): string {
  return text
    .replace(ISO_TIMESTAMP, "<timestamp>")
    .replace(CLOCK_TIME, "<timestamp>")
    .replace(UUID, "<uuid>")
    .replace(HEX_ADDRESS, "<hex>")
    .replace(LINE_WORD, "line <n>")
    .replace(LINE_COLUMN, ":<n>")
    .replace(WHITESPACE, " ")
    .trim();
}

/**
 * Returns a SHA-256 hex fingerprint of a failure after stripping volatile
 * details (timestamps, UUIDs, line/column numbers, hex addresses). The raw
 * message is never returned, so secrets in it are not exposed.
 */
export function computeFailureFingerprint(testName: string, message: string): string {
  if (typeof testName !== "string" || typeof message !== "string") {
    throw new TypeError("computeFailureFingerprint expects string testName and message");
  }
  // JSON encoding keeps the boundary between the two fields unambiguous.
  const canonical = JSON.stringify([normalizeVolatile(testName), normalizeVolatile(message)]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function isCurrentFailure(value: unknown): value is CurrentFailure {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.testName === "string" && typeof record.message === "string";
}

function isHistoricalFailure(value: unknown): value is HistoricalFailure {
  if (!isCurrentFailure(value)) return false;
  const prId = (value as unknown as Record<string, unknown>).prId;
  return typeof prId === "string" && prId.trim() !== "";
}

/**
 * Identifies current failures whose fingerprint already failed in at least
 * two distinct PRs of the history. Malformed entries are skipped. Results
 * follow the order of first appearance in currentFailures, one per fingerprint.
 */
export function detectKnownFlakes(
  history: readonly HistoricalFailure[],
  currentFailures: readonly CurrentFailure[],
): KnownFlake[] {
  const prsByFingerprint = new Map<string, Set<string>>();
  for (const entry of Array.isArray(history) ? history : []) {
    if (!isHistoricalFailure(entry)) continue;
    const fingerprint = computeFailureFingerprint(entry.testName, entry.message);
    let prIds = prsByFingerprint.get(fingerprint);
    if (!prIds) {
      prIds = new Set();
      prsByFingerprint.set(fingerprint, prIds);
    }
    prIds.add(entry.prId.trim());
  }

  const flakes: KnownFlake[] = [];
  const seen = new Set<string>();
  for (const failure of Array.isArray(currentFailures) ? currentFailures : []) {
    if (!isCurrentFailure(failure)) continue;
    const fingerprint = computeFailureFingerprint(failure.testName, failure.message);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const prIds = prsByFingerprint.get(fingerprint);
    if (!prIds || prIds.size < MIN_DISTINCT_PRS) continue;
    flakes.push({
      fingerprint,
      testName: failure.testName,
      prIds: [...prIds].sort(),
    });
  }
  return flakes;
}
