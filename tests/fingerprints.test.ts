import { describe, expect, it } from "vitest";
import { computeFailureFingerprint, detectKnownFlakes } from "../src/fingerprints.js";
import type { CurrentFailure, HistoricalFailure } from "../src/fingerprints.js";

describe("computeFailureFingerprint", () => {
  it("returns a stable 64-char SHA-256 hex digest", () => {
    const a = computeFailureFingerprint("math > adds", "expected 1 to be 2");
    const b = computeFailureFingerprint("math > adds", "expected 1 to be 2");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it("ignores volatile timestamps, UUIDs, line numbers, and hex addresses", () => {
    const first = computeFailureFingerprint(
      "db > connects",
      "2024-01-02T03:04:05.123Z request 123e4567-e89b-12d3-a456-426614174000 failed at 0x7ffd1234 (src/db.ts:10:15) line 42",
    );
    const second = computeFailureFingerprint(
      "db > connects",
      "2025-11-30 23:59:59+02:00 request 9F8E7D6C-5B4A-3210-FEDC-BA9876543210 failed at 0xDEADBEEF (src/db.ts:200:3) line 7",
    );
    expect(first).toBe(second);
  });

  it("normalizes whitespace differences", () => {
    expect(computeFailureFingerprint("t", "  a \n\tb ")).toBe(computeFailureFingerprint("t", "a b"));
  });

  it("distinguishes different test names and messages", () => {
    const base = computeFailureFingerprint("a", "boom");
    expect(computeFailureFingerprint("b", "boom")).not.toBe(base);
    expect(computeFailureFingerprint("a", "bang")).not.toBe(base);
  });

  it("keeps the field boundary unambiguous", () => {
    expect(computeFailureFingerprint("ab", "c")).not.toBe(computeFailureFingerprint("a", "bc"));
  });

  it("handles empty strings", () => {
    expect(computeFailureFingerprint("", "")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not leak the raw message", () => {
    const secret = "token=" + "hunter2";
    expect(computeFailureFingerprint("auth", secret)).not.toContain("hunter2");
  });

  it("throws on non-string input", () => {
    expect(() => computeFailureFingerprint(undefined as unknown as string, "x")).toThrow(TypeError);
    expect(() => computeFailureFingerprint("x", 42 as unknown as string)).toThrow(TypeError);
  });
});

describe("detectKnownFlakes", () => {
  const history: HistoricalFailure[] = [
    { prId: "101", testName: "api > retries", message: "timeout at 2024-01-01T00:00:00Z (src/api.ts:5:1)" },
    { prId: "102", testName: "api > retries", message: "timeout at 2024-02-02T11:11:11Z (src/api.ts:9:3)" },
    { prId: "102", testName: "api > retries", message: "timeout at 2024-02-03T11:11:11Z (src/api.ts:9:3)" },
    { prId: "103", testName: "ui > renders", message: "snapshot mismatch" },
    { prId: "103", testName: "ui > renders", message: "snapshot mismatch" },
  ];

  it("flags failures recurring across at least two distinct PRs", () => {
    const current: CurrentFailure[] = [
      { testName: "api > retries", message: "timeout at 2026-12-22T08:00:00Z (src/api.ts:77:2)" },
    ];
    const flakes = detectKnownFlakes(history, current);
    expect(flakes).toEqual([
      {
        fingerprint: computeFailureFingerprint("api > retries", "timeout at 2020-05-05T05:05:05Z (src/api.ts:1:1)"),
        testName: "api > retries",
        prIds: ["101", "102"],
      },
    ]);
  });

  it("does not flag failures seen in only one PR, even repeatedly", () => {
    expect(detectKnownFlakes(history, [{ testName: "ui > renders", message: "snapshot mismatch" }])).toEqual([]);
  });

  it("does not flag failures absent from history or with different messages", () => {
    expect(
      detectKnownFlakes(history, [
        { testName: "api > retries", message: "connection refused" },
        { testName: "new > test", message: "boom" },
      ]),
    ).toEqual([]);
  });

  it("deduplicates current failures by fingerprint", () => {
    const current: CurrentFailure[] = [
      { testName: "api > retries", message: "timeout at 2026-12-22T08:00:00Z (src/api.ts:1:1)" },
      { testName: "api > retries", message: "timeout at 2026-12-22T09:00:00Z (src/api.ts:2:2)" },
    ];
    expect(detectKnownFlakes(history, current)).toHaveLength(1);
  });

  it("is deterministic regardless of history order", () => {
    const current: CurrentFailure[] = [
      { testName: "api > retries", message: "timeout at 2026-12-22T08:00:00Z (src/api.ts:1:1)" },
    ];
    const forward = detectKnownFlakes(history, current);
    const reversed = detectKnownFlakes([...history].reverse(), current);
    expect(forward).toHaveLength(1);
    expect(reversed).toEqual(forward);
  });

  it("returns an empty list for empty inputs", () => {
    expect(detectKnownFlakes([], [])).toEqual([]);
    expect(detectKnownFlakes(history, [])).toEqual([]);
    expect(detectKnownFlakes([], [{ testName: "a", message: "b" }])).toEqual([]);
  });

  it("skips malformed entries and non-array inputs", () => {
    const malformed = [
      null,
      42,
      { prId: "", testName: "api > retries", message: "timeout at x (src/api.ts:1:1)" },
      { prId: 7, testName: "api > retries", message: "timeout at x (src/api.ts:1:1)" },
      { prId: "201", testName: "api > retries" },
      { prId: "201", testName: "api > retries", message: "timeout at x (src/api.ts:1:1)" },
    ] as unknown as HistoricalFailure[];
    const current = [null, { testName: 1 }, { testName: "api > retries", message: "timeout at x (src/api.ts:1:1)" }] as unknown as CurrentFailure[];
    expect(detectKnownFlakes(malformed, current)).toEqual([]);
    expect(detectKnownFlakes(null as unknown as HistoricalFailure[], current)).toEqual([]);
    expect(detectKnownFlakes(history, undefined as unknown as CurrentFailure[])).toEqual([]);
  });

  it("does not include raw failure messages in results", () => {
    const secret = "password=" + "hunter2";
    const leaky: HistoricalFailure[] = [
      { prId: "1", testName: "auth", message: secret },
      { prId: "2", testName: "auth", message: secret },
    ];
    const flakes = detectKnownFlakes(leaky, [{ testName: "auth", message: secret }]);
    expect(flakes).toHaveLength(1);
    expect(JSON.stringify(flakes)).not.toContain("hunter2");
  });
});
