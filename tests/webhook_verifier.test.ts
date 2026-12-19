import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_PAYLOAD_BYTES,
  DeliveryReplayGuard,
  computeSignature256,
  createWebhookVerifier,
  verifySignature256,
} from "../src/webhook_verifier.js";

// Test vector from GitHub's "Validating webhook deliveries" documentation.
const DOC_SECRET = "It's a Secret to Everybody";
const DOC_PAYLOAD = "Hello, World!";
const DOC_SIGNATURE = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

const SECRET = "hunter2";
const PAYLOAD = '{"action":"opened","number":42}';

function fakeClock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

describe("computeSignature256", () => {
  it("matches GitHub's documented test vector", () => {
    expect(computeSignature256(DOC_SECRET, DOC_PAYLOAD)).toBe(DOC_SIGNATURE);
  });

  it("signs strings and equivalent bytes identically", () => {
    const bytes = new TextEncoder().encode(PAYLOAD);
    expect(computeSignature256(SECRET, bytes)).toBe(computeSignature256(SECRET, PAYLOAD));
  });

  it("rejects an empty secret", () => {
    expect(() => computeSignature256("", PAYLOAD)).toThrow(/secret/);
  });
});

describe("verifySignature256", () => {
  it("accepts the documented signature", () => {
    expect(verifySignature256(DOC_SECRET, DOC_PAYLOAD, DOC_SIGNATURE)).toBe(true);
  });

  it("accepts an uppercase hex digest", () => {
    const upper = "sha256=" + DOC_SIGNATURE.slice("sha256=".length).toUpperCase();
    expect(verifySignature256(DOC_SECRET, DOC_PAYLOAD, upper)).toBe(true);
  });

  it("rejects a wrong secret or tampered payload", () => {
    expect(verifySignature256("wrong", DOC_PAYLOAD, DOC_SIGNATURE)).toBe(false);
    expect(verifySignature256(DOC_SECRET, DOC_PAYLOAD + " ", DOC_SIGNATURE)).toBe(false);
  });

  it("rejects a single flipped digest character", () => {
    const flipped = DOC_SIGNATURE.slice(0, -1) + (DOC_SIGNATURE.endsWith("7") ? "8" : "7");
    expect(verifySignature256(DOC_SECRET, DOC_PAYLOAD, flipped)).toBe(false);
  });

  it.each([
    ["undefined", undefined],
    ["empty", ""],
    ["missing prefix", DOC_SIGNATURE.slice("sha256=".length)],
    ["sha1 prefix", "sha1=" + DOC_SIGNATURE.slice("sha256=".length)],
    ["truncated digest", DOC_SIGNATURE.slice(0, -2)],
    ["extra digest bytes", DOC_SIGNATURE + "00"],
    ["non-hex digest", "sha256=" + "z".repeat(64)],
    ["surrounding whitespace", ` ${DOC_SIGNATURE} `],
  ])("rejects a malformed header (%s) without throwing", (_label, header) => {
    expect(verifySignature256(DOC_SECRET, DOC_PAYLOAD, header)).toBe(false);
  });
});

describe("DeliveryReplayGuard", () => {
  it("accepts a new ID once and rejects repeats", () => {
    const guard = new DeliveryReplayGuard({ now: fakeClock().now });
    expect(guard.checkAndRecord("a")).toBe(true);
    expect(guard.checkAndRecord("a")).toBe(false);
    expect(guard.checkAndRecord("b")).toBe(true);
    expect(guard.has("a")).toBe(true);
    expect(guard.size).toBe(2);
  });

  it("forgets IDs after the TTL elapses", () => {
    const clock = fakeClock();
    const guard = new DeliveryReplayGuard({ ttlMs: 100, now: clock.now });
    guard.checkAndRecord("a");
    clock.advance(99);
    expect(guard.checkAndRecord("a")).toBe(false);
    clock.advance(1);
    expect(guard.has("a")).toBe(false);
    expect(guard.size).toBe(0);
    expect(guard.checkAndRecord("a")).toBe(true);
  });

  it("evicts the oldest ID when over capacity", () => {
    const guard = new DeliveryReplayGuard({ maxEntries: 2, now: fakeClock().now });
    guard.checkAndRecord("a");
    guard.checkAndRecord("b");
    guard.checkAndRecord("c");
    expect(guard.size).toBe(2);
    expect(guard.has("a")).toBe(false);
    expect(guard.has("b")).toBe(true);
    expect(guard.has("c")).toBe(true);
  });

  it.each([
    [{ ttlMs: 0 }],
    [{ ttlMs: -1 }],
    [{ maxEntries: 0 }],
    [{ maxEntries: 1.5 }],
  ])("rejects invalid options %j", (options) => {
    expect(() => new DeliveryReplayGuard(options)).toThrow(/positive integer/);
  });
});

describe("createWebhookVerifier", () => {
  const signed = (payload: string | Uint8Array, deliveryId = "delivery-1") => ({
    payload,
    signature: computeSignature256(SECRET, payload),
    deliveryId,
  });

  it("accepts a correctly signed delivery", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    expect(verify(signed(PAYLOAD))).toEqual({ ok: true, deliveryId: "delivery-1" });
  });

  it("accepts a Uint8Array payload", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    expect(verify(signed(new TextEncoder().encode(PAYLOAD))).ok).toBe(true);
  });

  it("rejects a replayed delivery ID", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    expect(verify(signed(PAYLOAD)).ok).toBe(true);
    expect(verify(signed(PAYLOAD))).toEqual({ ok: false, reason: "replayed_delivery" });
    expect(verify(signed(PAYLOAD, "delivery-2")).ok).toBe(true);
  });

  it("accepts a delivery ID again after the replay TTL", () => {
    const clock = fakeClock();
    const verify = createWebhookVerifier({ secret: SECRET, ttlMs: 1_000, now: clock.now });
    expect(verify(signed(PAYLOAD)).ok).toBe(true);
    clock.advance(1_000);
    expect(verify(signed(PAYLOAD)).ok).toBe(true);
  });

  it("does not record delivery IDs from forged requests", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    const forged = { ...signed(PAYLOAD), signature: computeSignature256("attacker", PAYLOAD) };
    expect(verify(forged)).toEqual({ ok: false, reason: "signature_mismatch" });
    expect(verify(signed(PAYLOAD)).ok).toBe(true);
  });

  it("rejects a tampered payload", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    const request = { ...signed(PAYLOAD), payload: PAYLOAD.replace("42", "43") };
    expect(verify(request)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("distinguishes missing and malformed signatures", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    const base = signed(PAYLOAD);
    expect(verify({ ...base, signature: undefined })).toEqual({ ok: false, reason: "missing_signature" });
    expect(verify({ ...base, signature: "" })).toEqual({ ok: false, reason: "missing_signature" });
    expect(verify({ ...base, signature: "sha256=abc" })).toEqual({ ok: false, reason: "malformed_signature" });
  });

  it("rejects missing or blank delivery IDs", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    expect(verify({ ...signed(PAYLOAD), deliveryId: undefined })).toEqual({
      ok: false,
      reason: "missing_delivery_id",
    });
    expect(verify(signed(PAYLOAD, "   "))).toEqual({ ok: false, reason: "missing_delivery_id" });
  });

  it("trims whitespace around the delivery ID", () => {
    const verify = createWebhookVerifier({ secret: SECRET, now: fakeClock().now });
    expect(verify(signed(PAYLOAD, " id-7 "))).toEqual({ ok: true, deliveryId: "id-7" });
    expect(verify(signed(PAYLOAD, "id-7"))).toEqual({ ok: false, reason: "replayed_delivery" });
  });

  it("enforces the payload size limit in UTF-8 bytes", () => {
    const verify = createWebhookVerifier({ secret: SECRET, maxPayloadBytes: 4, now: fakeClock().now });
    expect(verify(signed("abcd", "a")).ok).toBe(true);
    expect(verify(signed("abcde", "b"))).toEqual({ ok: false, reason: "payload_too_large" });
    // "é" is two bytes in UTF-8, so three of them exceed four bytes.
    expect(verify(signed("ééé", "c"))).toEqual({ ok: false, reason: "payload_too_large" });
    expect(verify(signed(new Uint8Array(5), "d"))).toEqual({ ok: false, reason: "payload_too_large" });
  });

  it("checks payload size before the signature", () => {
    const verify = createWebhookVerifier({ secret: SECRET, maxPayloadBytes: 1, now: fakeClock().now });
    expect(verify({ payload: "too big", signature: undefined, deliveryId: undefined })).toEqual({
      ok: false,
      reason: "payload_too_large",
    });
  });

  it("defaults the size limit to GitHub's 25 MB cap", () => {
    expect(DEFAULT_MAX_PAYLOAD_BYTES).toBe(25 * 1024 * 1024);
  });

  it("validates its options eagerly", () => {
    expect(() => createWebhookVerifier({ secret: "" })).toThrow(/secret/);
    expect(() => createWebhookVerifier({ secret: SECRET, maxPayloadBytes: 0 })).toThrow(/positive integer/);
    expect(() => createWebhookVerifier({ secret: SECRET, ttlMs: -5 })).toThrow(/positive integer/);
  });
});
