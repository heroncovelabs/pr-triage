// GitHub webhook verifier: checks the `X-Hub-Signature-256` HMAC-SHA256
// signature of a delivery in constant time, rejects oversized payloads before
// hashing them, and refuses replays of an already-accepted `X-GitHub-Delivery`
// ID.
//
// Zero runtime dependencies beyond Node's built-in `crypto`. The replay guard
// is in-memory and takes an injectable clock so behaviour is deterministic.

import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_256_HEADER = "x-hub-signature-256";
export const DELIVERY_ID_HEADER = "x-github-delivery";
/** GitHub caps webhook payloads at 25 MB. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 25 * 1024 * 1024;
/** How long an accepted delivery ID is remembered. */
export const DEFAULT_REPLAY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_TRACKED_DELIVERIES = 10_000;

const SIGNATURE_PREFIX = "sha256=";
const SIGNATURE_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export type WebhookPayload = string | Uint8Array;

export type WebhookRejectReason =
  | "payload_too_large"
  | "missing_signature"
  | "malformed_signature"
  | "signature_mismatch"
  | "missing_delivery_id"
  | "replayed_delivery";

export type WebhookVerifyResult =
  | { ok: true; deliveryId: string }
  | { ok: false; reason: WebhookRejectReason };

export interface WebhookRequest {
  /** Raw request body exactly as received; never a re-serialized object. */
  payload: WebhookPayload;
  /** Value of the `X-Hub-Signature-256` header. */
  signature: string | undefined;
  /** Value of the `X-GitHub-Delivery` header. */
  deliveryId: string | undefined;
}

export interface ReplayGuardOptions {
  /** Milliseconds an accepted ID is remembered; must be positive. */
  ttlMs?: number;
  /** Upper bound on remembered IDs; the oldest is evicted first. */
  maxEntries?: number;
  /** Clock in epoch milliseconds; defaults to `Date.now`. */
  now?: () => number;
}

export interface WebhookVerifierOptions extends ReplayGuardOptions {
  /** Webhook secret configured on GitHub; must be non-empty. */
  secret: string;
  /** Payloads larger than this many bytes are rejected unhashed. */
  maxPayloadBytes?: number;
}

function payloadByteLength(payload: WebhookPayload): number {
  return typeof payload === "string" ? Buffer.byteLength(payload, "utf8") : payload.byteLength;
}

function assertSecret(secret: string): void {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("webhook secret must be a non-empty string");
  }
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
}

/** Returns the `sha256=<hex>` signature GitHub would send for `payload`. */
export function computeSignature256(secret: string, payload: WebhookPayload): string {
  assertSecret(secret);
  return SIGNATURE_PREFIX + createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Constant-time check of an `X-Hub-Signature-256` header value. Malformed
 * headers are rejected before any comparison, so `timingSafeEqual` always
 * compares two 32-byte digests.
 */
export function verifySignature256(
  secret: string,
  payload: WebhookPayload,
  signature: string | undefined,
): boolean {
  assertSecret(secret);
  const provided = parseSignature(signature);
  if (provided === undefined) return false;
  const expected = createHmac("sha256", secret).update(payload).digest();
  return timingSafeEqual(expected, provided);
}

function parseSignature(signature: string | undefined): Buffer | undefined {
  if (typeof signature !== "string" || !signature.startsWith(SIGNATURE_PREFIX)) return undefined;
  const hex = signature.slice(SIGNATURE_PREFIX.length);
  return SIGNATURE_HEX_PATTERN.test(hex) ? Buffer.from(hex, "hex") : undefined;
}

/** Remembers accepted delivery IDs for a bounded time and count. */
export class DeliveryReplayGuard {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  /** Delivery ID -> expiry time; Map order is insertion order (oldest first). */
  private readonly seen = new Map<string, number>();

  constructor(options: ReplayGuardOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_REPLAY_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_TRACKED_DELIVERIES;
    this.now = options.now ?? Date.now;
    assertPositiveInteger("ttlMs", this.ttlMs);
    assertPositiveInteger("maxEntries", this.maxEntries);
  }

  get size(): number {
    this.prune(this.now());
    return this.seen.size;
  }

  has(deliveryId: string): boolean {
    const expiresAt = this.seen.get(deliveryId);
    return expiresAt !== undefined && expiresAt > this.now();
  }

  /** Records `deliveryId`; returns false if it was already seen and unexpired. */
  checkAndRecord(deliveryId: string): boolean {
    const now = this.now();
    this.prune(now);
    if (this.seen.has(deliveryId)) return false;
    this.seen.set(deliveryId, now + this.ttlMs);
    while (this.seen.size > this.maxEntries) {
      const oldest = this.seen.keys().next().value as string;
      this.seen.delete(oldest);
    }
    return true;
  }

  private prune(now: number): void {
    // Entries share one TTL, so expiry order matches insertion order.
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt > now) break;
      this.seen.delete(id);
    }
  }
}

/**
 * Builds a verifier that checks, in order: payload size, signature, then
 * delivery ID replay. A delivery ID is only recorded once its signature is
 * valid, so forged requests cannot burn legitimate IDs.
 */
export function createWebhookVerifier(
  options: WebhookVerifierOptions,
): (request: WebhookRequest) => WebhookVerifyResult {
  const { secret } = options;
  assertSecret(secret);
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  assertPositiveInteger("maxPayloadBytes", maxPayloadBytes);
  const guard = new DeliveryReplayGuard(options);

  return (request) => {
    if (payloadByteLength(request.payload) > maxPayloadBytes) {
      return { ok: false, reason: "payload_too_large" };
    }
    if (request.signature === undefined || request.signature === "") {
      return { ok: false, reason: "missing_signature" };
    }
    if (parseSignature(request.signature) === undefined) {
      return { ok: false, reason: "malformed_signature" };
    }
    if (!verifySignature256(secret, request.payload, request.signature)) {
      return { ok: false, reason: "signature_mismatch" };
    }
    const deliveryId = request.deliveryId?.trim();
    if (!deliveryId) return { ok: false, reason: "missing_delivery_id" };
    if (!guard.checkAndRecord(deliveryId)) return { ok: false, reason: "replayed_delivery" };
    return { ok: true, deliveryId };
  };
}
