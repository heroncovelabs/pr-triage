import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clusterFailures,
  fingerprintError,
  normalizeErrorText,
} from "../src/error_fingerprint_clusterer.js";

describe("normalizeErrorText", () => {
  it("replaces ISO and wall-clock timestamps", () => {
    expect(normalizeErrorText("2024-05-01T12:34:56.1234567Z ##[error]boom")).toBe(
      "<timestamp> ##[error]boom",
    );
    expect(normalizeErrorText("2024-05-01 12:34:56,789+02:00 ERROR boom")).toBe(
      "<timestamp> ERROR boom",
    );
    expect(normalizeErrorText("[09:15:00.5] boom")).toBe("[<timestamp>] boom");
  });

  it("replaces memory addresses case-insensitively", () => {
    expect(normalizeErrorText("<Foo object at 0x7F3a2b1C>")).toBe("<Foo object at 0x<addr>>");
    expect(normalizeErrorText("segfault at 0xdeadbeef ip 0x00401000")).toBe(
      "segfault at 0x<addr> ip 0x<addr>",
    );
  });

  it("collapses per-run temp directories on Linux, macOS and Windows", () => {
    expect(normalizeErrorText("ENOENT: /tmp/jest_ab12cd/src/foo.ts")).toBe(
      "ENOENT: <tmp>/src/foo.ts",
    );
    expect(normalizeErrorText("open /private/var/folders/x1/y2z3/T/tmp.Ab9/out.log")).toBe(
      "open <tmp>/out.log",
    );
    expect(normalizeErrorText("open /var/folders/x1/y2z3/T/build-42/out.log")).toBe(
      "open <tmp>/out.log",
    );
    expect(
      normalizeErrorText("at C:\\Users\\runneradmin\\AppData\\Local\\Temp\\abc123\\a.js"),
    ).toBe("at <tmp>/a.js");
  });

  it("leaves non-temp paths that merely contain /tmp untouched", () => {
    expect(normalizeErrorText("cannot read /var/tmp/cache")).toBe("cannot read /var/tmp/cache");
  });

  it("removes line and column jitter", () => {
    expect(normalizeErrorText("at run (src/app.ts:42:17)")).toBe("at run (src/app.ts:<line>)");
    expect(normalizeErrorText("src/app.go:7: undefined: x")).toBe(
      "src/app.go:<line>: undefined: x",
    );
    expect(normalizeErrorText('File "app.py", line 128, in main')).toBe(
      'File "app.py", line <line>, in main',
    );
  });

  it("strips ANSI codes, normalizes newlines and whitespace, and drops blank lines", () => {
    const raw = "\u001b[31mError:\u001b[0m   boom\r\n\r\n\t  at x  \r";
    expect(normalizeErrorText(raw)).toBe("Error: boom\nat x");
  });

  it("returns an empty string for empty or whitespace-only input", () => {
    expect(normalizeErrorText("")).toBe("");
    expect(normalizeErrorText(" \n\t\r\n")).toBe("");
  });

  it("keeps the meaningful parts of the message intact", () => {
    expect(normalizeErrorText("TypeError: Cannot read properties of undefined (reading 'id')")).toBe(
      "TypeError: Cannot read properties of undefined (reading 'id')",
    );
  });
});

describe("fingerprintError", () => {
  it("returns the SHA-256 hex digest of the normalized text", () => {
    const result = fingerprintError("Error at 0x1f");
    expect(result.normalized).toBe("Error at 0x<addr>");
    expect(result.fingerprint).toBe(
      createHash("sha256").update("Error at 0x<addr>").digest("hex"),
    );
    expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable across repeated calls", () => {
    const text = "2024-01-01T00:00:00Z boom at /tmp/x1/a.ts:1:2";
    expect(fingerprintError(text)).toEqual(fingerprintError(text));
  });

  it("matches noisy variants of the same stack trace", () => {
    const a = [
      "2024-05-01T10:00:00Z TypeError: bad value <Obj at 0x7ffee1>",
      "    at parse (/tmp/run-aaa/src/parse.ts:10:5)",
      "    at main (/tmp/run-aaa/src/main.ts:3:1)",
    ].join("\n");
    const b = [
      "\u001b[31m2024-06-02T23:59:59.999Z TypeError: bad value <Obj at 0x10a2b3>\u001b[0m",
      "  at parse (/tmp/run-bbb/src/parse.ts:12:9)\r",
      "  at main (/tmp/run-bbb/src/main.ts:4:1)\r",
    ].join("\n");
    expect(fingerprintError(a).fingerprint).toBe(fingerprintError(b).fingerprint);
  });

  it("distinguishes genuinely different errors", () => {
    expect(fingerprintError("TypeError: x is undefined").fingerprint).not.toBe(
      fingerprintError("TypeError: y is undefined").fingerprint,
    );
    expect(fingerprintError("at a (src/a.ts:1:1)").fingerprint).not.toBe(
      fingerprintError("at a (src/b.ts:1:1)").fingerprint,
    );
  });

  it("fingerprints empty input as the hash of the empty string", () => {
    expect(fingerprintError("")).toEqual({
      fingerprint: createHash("sha256").update("").digest("hex"),
      normalized: "",
    });
  });
});

describe("clusterFailures", () => {
  it("returns no clusters for no failures", () => {
    expect(clusterFailures([])).toEqual([]);
  });

  it("clusters duplicate failures across jobs", () => {
    const clusters = clusterFailures([
      { jobId: "linux", text: "Error: boom at 0x1 (src/a.ts:1:1)" },
      { jobId: "macos", text: "Error: boom at 0x2 (src/a.ts:9:3)" },
      { jobId: "windows", text: "Error: other" },
    ]);

    expect(clusters).toHaveLength(2);
    expect(clusters[0]).toEqual({
      fingerprint: fingerprintError("Error: boom at 0x1 (src/a.ts:1:1)").fingerprint,
      normalized: "Error: boom at 0x<addr> (src/a.ts:<line>)",
      sample: "Error: boom at 0x1 (src/a.ts:1:1)",
      jobIds: ["linux", "macos"],
      occurrences: 2,
    });
    expect(clusters[1]).toMatchObject({
      normalized: "Error: other",
      jobIds: ["windows"],
      occurrences: 1,
    });
  });

  it("counts every occurrence but lists each job once, sorted", () => {
    const [cluster] = clusterFailures([
      { jobId: "b", text: "boom" },
      { jobId: "a", text: "boom" },
      { jobId: "b", text: "boom" },
    ]);
    expect(cluster.occurrences).toBe(3);
    expect(cluster.jobIds).toEqual(["a", "b"]);
    expect(cluster.sample).toBe("boom");
  });

  it("orders by occurrences descending, then fingerprint ascending", () => {
    const texts = ["alpha", "beta", "gamma", "delta"];
    const clusters = clusterFailures([
      ...texts.map((text, i) => ({ jobId: `j${i}`, text })),
      { jobId: "extra", text: "gamma" },
    ]);

    expect(clusters[0].normalized).toBe("gamma");
    const rest = clusters.slice(1).map((c) => c.fingerprint);
    expect(rest).toEqual([...rest].sort());
  });

  it("is independent of input order", () => {
    const failures = [
      { jobId: "j1", text: "x" },
      { jobId: "j2", text: "y" },
      { jobId: "j3", text: "x" },
      { jobId: "j4", text: "z" },
    ];
    expect(clusterFailures([...failures].reverse())).toEqual(clusterFailures(failures));
  });

  it("does not mutate its input", () => {
    const failures = [{ jobId: "j1", text: "boom" }];
    const snapshot = structuredClone(failures);
    clusterFailures(failures);
    expect(failures).toEqual(snapshot);
  });
});
