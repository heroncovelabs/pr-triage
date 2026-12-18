import { describe, expect, it } from "vitest";
import { extractErrorWindows } from "../src/log_chunker.js";

function numberedLines(count: number, prefix = "line"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`);
}

describe("extractErrorWindows", () => {
  it("returns no windows for an empty log", () => {
    expect(extractErrorWindows("")).toEqual([]);
  });

  it("returns no windows when nothing fails", () => {
    const log = numberedLines(50).join("\n");

    expect(extractErrorWindows(log)).toEqual([]);
  });

  it("slices default context around a single error", () => {
    const lines = numberedLines(40);
    lines[19] = "TypeError: cannot read properties of undefined";
    const result = extractErrorWindows(lines.join("\n"));

    expect(result).toEqual([
      {
        startLine: 15,
        endLine: 30,
        triggerLines: [20],
        text: lines.slice(14, 30).join("\n"),
        truncated: false,
      },
    ]);
  });

  it("honours custom context sizes", () => {
    const lines = numberedLines(20);
    lines[9] = "error: build failed";
    const [window] = extractErrorWindows(lines.join("\n"), {
      contextBefore: 1,
      contextAfter: 2,
    });

    expect(window.startLine).toBe(9);
    expect(window.endLine).toBe(12);
    expect(window.text).toBe("line 9\nerror: build failed\nline 11\nline 12");
  });

  it("supports zero context", () => {
    const lines = numberedLines(5);
    lines[2] = "FAIL tests/a.test.ts";
    const result = extractErrorWindows(lines.join("\n"), {
      contextBefore: 0,
      contextAfter: 0,
    });

    expect(result).toEqual([
      {
        startLine: 3,
        endLine: 3,
        triggerLines: [3],
        text: "FAIL tests/a.test.ts",
        truncated: false,
      },
    ]);
  });

  it("clamps windows to the start and end of the log", () => {
    const lines = ["Error: first", "ok", "ok", "Error: last"];
    const result = extractErrorWindows(lines.join("\n"));

    expect(result).toEqual([
      {
        startLine: 1,
        endLine: 4,
        triggerLines: [1, 4],
        text: lines.join("\n"),
        truncated: false,
      },
    ]);
  });

  it("keeps distant failures in separate windows in log order", () => {
    const lines = numberedLines(100);
    lines[9] = "AssertionError: expected 1 to be 2";
    lines[79] = "FAILED tests/test_api.py::test_get";
    const result = extractErrorWindows(lines.join("\n"), {
      contextBefore: 2,
      contextAfter: 2,
    });

    expect(result.map((w) => [w.startLine, w.endLine, w.triggerLines])).toEqual([
      [8, 12, [10]],
      [78, 82, [80]],
    ]);
  });

  it("merges overlapping ranges into one window", () => {
    const lines = numberedLines(30);
    lines[9] = "Error: one";
    lines[13] = "Error: two";
    const result = extractErrorWindows(lines.join("\n"), {
      contextBefore: 2,
      contextAfter: 2,
    });

    expect(result.map((w) => [w.startLine, w.endLine, w.triggerLines])).toEqual([
      [8, 16, [10, 14]],
    ]);
  });

  it("merges adjacent ranges that touch without overlapping", () => {
    const lines = numberedLines(30);
    lines[9] = "Error: one";
    lines[14] = "Error: two";
    const touching = extractErrorWindows(lines.join("\n"), {
      contextBefore: 2,
      contextAfter: 2,
    });
    lines[14] = "line 15";
    lines[15] = "Error: two";
    const separate = extractErrorWindows(lines.join("\n"), {
      contextBefore: 2,
      contextAfter: 2,
    });

    expect(touching.map((w) => [w.startLine, w.endLine])).toEqual([[8, 17]]);
    expect(separate.map((w) => [w.startLine, w.endLine])).toEqual([
      [8, 12],
      [14, 18],
    ]);
  });

  it("covers a whole JavaScript stack trace in one window", () => {
    const log = [
      "> vitest run",
      " FAIL  tests/foo.test.ts > adds",
      "AssertionError: expected 3 to be 4",
      "    at Object.<anonymous> (tests/foo.test.ts:5:17)",
      "    at runTest (node_modules/vitest/dist/runner.js:10:3)",
      "    at runSuite (node_modules/vitest/dist/runner.js:20:5)",
      "",
      "Test Files  1 failed (1)",
    ].join("\n");
    const result = extractErrorWindows(log, { contextBefore: 0, contextAfter: 0 });

    expect(result).toHaveLength(1);
    expect(result[0].startLine).toBe(2);
    expect(result[0].endLine).toBe(6);
    expect(result[0].triggerLines).toEqual([2, 3, 4, 5, 6]);
  });

  it("recognises Python tracebacks, Rust panics and compiler errors", () => {
    const log = [
      "Traceback (most recent call last):",
      '  File "app.py", line 3, in <module>',
      "ok",
      "thread 'main' panicked at src/main.rs:2:5",
      "ok",
      "error[E0308]: mismatched types",
      "ok",
      "src/a.ts(1,7): error TS2322: Type 'string' is not assignable",
      "ok",
      "java.lang.NullPointerException",
    ].join("\n");
    const result = extractErrorWindows(log, { contextBefore: 0, contextAfter: 0 });

    expect(result.flatMap((w) => w.triggerLines)).toEqual([1, 2, 4, 6, 8, 10]);
  });

  it("does not treat ordinary log lines as errors", () => {
    const log = [
      "Run npm test",
      "0 errors, 0 warnings",
      "Errors: none",
      "PASS tests/ok.test.ts",
      "Done in 3.2s",
    ].join("\n");

    expect(extractErrorWindows(log)).toEqual([]);
  });

  it("normalizes CRLF and ignores a trailing newline", () => {
    const crlf = extractErrorWindows("ok\r\nError: boom\r\nok\r\n");
    const lf = extractErrorWindows("ok\nError: boom\nok");

    expect(crlf).toEqual(lf);
    expect(crlf).toEqual([
      {
        startLine: 1,
        endLine: 3,
        triggerLines: [2],
        text: "ok\nError: boom\nok",
        truncated: false,
      },
    ]);
  });

  it("drops lines past the byte budget and marks the window truncated", () => {
    const log = ["Error: boom", "aaaa", "bbbb", "cccc"].join("\n");
    const result = extractErrorWindows(log, { maxBytes: 21 });

    expect(result).toEqual([
      {
        startLine: 1,
        endLine: 3,
        triggerLines: [1],
        text: "Error: boom\naaaa\nbbbb",
        truncated: true,
      },
    ]);
  });

  it("cuts an oversized line at the budget", () => {
    const log = `Error: ${"x".repeat(100)}`;
    const [window] = extractErrorWindows(log, { maxBytes: 10 });

    expect(window.text).toBe("Error: xxx");
    expect(window.truncated).toBe(true);
  });

  it("never splits a multi-byte character when truncating", () => {
    const log = "Error: 日本語";
    const [window] = extractErrorWindows(log, { maxBytes: 12 });

    expect(window.text).toBe("Error: 日");
    expect(new TextEncoder().encode(window.text).length).toBeLessThanOrEqual(12);
  });

  it("omits a line when no whole character of it fits", () => {
    const log = "Error: x\n日本";
    const [window] = extractErrorWindows(log, { maxBytes: 11 });

    expect(window.endLine).toBe(1);
    expect(window.text).toBe("Error: x");
    expect(window.truncated).toBe(true);
  });

  it("shares the byte budget across windows and stops once exhausted", () => {
    const lines = numberedLines(40);
    lines[0] = "Error: a";
    lines[20] = "Error: b";
    lines[39] = "Error: c";
    const log = lines.join("\n");
    const options = { contextBefore: 0, contextAfter: 0 };

    expect(extractErrorWindows(log, { ...options, maxBytes: 8 })).toEqual([
      { startLine: 1, endLine: 1, triggerLines: [1], text: "Error: a", truncated: false },
    ]);
    expect(extractErrorWindows(log, { ...options, maxBytes: 20 })).toEqual([
      { startLine: 1, endLine: 1, triggerLines: [1], text: "Error: a", truncated: false },
      { startLine: 21, endLine: 21, triggerLines: [21], text: "Error: b", truncated: false },
      { startLine: 40, endLine: 40, triggerLines: [40], text: "Erro", truncated: true },
    ]);
  });

  it("keeps total output within maxBytes for a large log", () => {
    const lines = numberedLines(5000, "noise");
    for (let i = 50; i < lines.length; i += 100) {
      lines[i] = `Error: failure ${i}`;
    }
    const maxBytes = 2048;
    const result = extractErrorWindows(lines.join("\n"), { maxBytes });
    const total = result.reduce(
      (sum, w) => sum + new TextEncoder().encode(w.text).length,
      0,
    );

    expect(total).toBeLessThanOrEqual(maxBytes);
    expect(result.at(-1)?.truncated).toBe(true);
    expect(result.slice(0, -1).every((w) => !w.truncated)).toBe(true);
  });

  it.each([
    ["negative contextBefore", { contextBefore: -1 }],
    ["fractional contextAfter", { contextAfter: 1.5 }],
    ["zero maxBytes", { maxBytes: 0 }],
    ["NaN maxBytes", { maxBytes: Number.NaN }],
  ])("rejects invalid options: %s", (_label, options) => {
    expect(() => extractErrorWindows("Error: x", options)).toThrow(RangeError);
  });

  it("is deterministic across repeated calls", () => {
    const lines = numberedLines(200);
    lines[30] = "Error: one";
    lines[35] = "    at fn (a.js:1:1)";
    lines[150] = "FAIL tests/b.test.ts";
    const log = lines.join("\n");

    const first = extractErrorWindows(log);
    const second = extractErrorWindows(log);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });
});
