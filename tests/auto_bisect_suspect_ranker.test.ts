import { describe, expect, it } from "vitest";
import {
  parseFailureTrace,
  PATH_WEIGHT,
  rankAutoBisectSuspects,
  SYMBOL_WEIGHT,
} from "../src/auto_bisect_suspect_ranker.js";
import type {
  BisectTrace,
  BisectTraceEntry,
  RankedBisectSuspect,
  SuspectCommit,
} from "../src/auto_bisect_suspect_ranker.js";

const NODE_STACK = [
  "Error: expected 1 to be 2",
  "    at Parser.parse (/ci/repo/src/parsers.ts:42:11)",
  "    at async runCase (/ci/repo/tests/parsers.test.ts:10:5)",
  "    at Object.<anonymous> (/ci/repo/tests/parsers.test.ts:3:1)",
  "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
  "    at run (/ci/repo/node_modules/vitest/dist/runner.js:1:1)",
].join("\n");

const PYTHON_STACK = [
  "Traceback (most recent call last):",
  '  File "/ci/repo/app/math.py", line 7, in divide',
  "    return a / b",
  "ZeroDivisionError: division by zero",
].join("\n");

function commit(sha: string, files: string[], symbols?: string[], message?: string): SuspectCommit {
  const out: SuspectCommit = { sha, files };
  if (symbols !== undefined) out.symbols = symbols;
  if (message !== undefined) out.message = message;
  return out;
}

function entry(testId: string, stack: string): BisectTraceEntry {
  return { testId, stack };
}

function trace(...entries: BisectTraceEntry[]): BisectTrace {
  return { entries };
}

function shas(results: RankedBisectSuspect[]): string[] {
  return results.map((result) => result.sha);
}

describe("parseFailureTrace", () => {
  it("parses V8 frames and skips internals, node_modules and anonymous frames", () => {
    expect(parseFailureTrace(NODE_STACK)).toEqual([
      { file: "/ci/repo/src/parsers.ts", line: 42, symbol: "Parser.parse" },
      { file: "/ci/repo/tests/parsers.test.ts", line: 10, symbol: "runCase" },
      { file: "/ci/repo/tests/parsers.test.ts", line: 3 },
    ]);
  });

  it("parses anonymous V8 frames, file URLs, Windows separators and constructed calls", () => {
    const stack = [
      "    at file:///ci/repo/src/a.ts:1:2",
      "    at new Widget (C:\\repo\\src\\widget.ts:9:3)",
      "    at Foo.bar [as baz] (src/foo.ts:5:1)",
      "    at async Promise.all (index 0)",
      "    at /ci/repo/src/plain.ts:12:4",
    ].join("\r\n");
    expect(parseFailureTrace(stack)).toEqual([
      { file: "/ci/repo/src/a.ts", line: 1 },
      { file: "C:/repo/src/widget.ts", line: 9, symbol: "Widget" },
      { file: "src/foo.ts", line: 5, symbol: "Foo.bar" },
      { file: "/ci/repo/src/plain.ts", line: 12 },
    ]);
  });

  it("parses Python frames and ignores module-level symbols", () => {
    const stack = `${PYTHON_STACK}\n  File "main.py", line 1, in <module>\n  File "bare.py", line 4`;
    expect(parseFailureTrace(stack)).toEqual([
      { file: "/ci/repo/app/math.py", line: 7, symbol: "divide" },
      { file: "main.py", line: 1 },
      { file: "bare.py", line: 4 },
    ]);
  });

  it("normalises file URLs so they can match repository-relative paths", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("url", ["src/parsers.ts"])],
      trace(entry("t1", "    at f (file:///ci/repo/src/parsers.ts:1:1)")),
    );
    expect(result).toMatchObject({ score: 0.6, pathScore: 1, matchedFiles: ["src/parsers.ts"] });
  });

  it("rejects a non-string stack", () => {
    expect(() => parseFailureTrace(42 as unknown as string)).toThrow(TypeError);
  });

  it("returns no frames for empty or frameless text", () => {
    expect(parseFailureTrace("")).toEqual([]);
    expect(parseFailureTrace("AssertionError: nope\n  expected true")).toEqual([]);
  });

  it("does not mutate or share state between calls", () => {
    const first = parseFailureTrace(NODE_STACK);
    const second = parseFailureTrace(NODE_STACK);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });
});

describe("rankAutoBisectSuspects: weights", () => {
  it("exposes weights that sum to one", () => {
    expect(PATH_WEIGHT).toBe(0.6);
    expect(SYMBOL_WEIGHT).toBe(0.4);
    expect(PATH_WEIGHT + SYMBOL_WEIGHT).toBeCloseTo(1, 10);
  });
});

describe("rankAutoBisectSuspects: happy paths", () => {
  it("scores a commit with an exact path and symbol match at 1.0", () => {
    const results = rankAutoBisectSuspects(
      [commit("abc123", ["src/parsers.ts"], ["parse"], "fix parser")],
      trace(entry("parsers > parses", NODE_STACK)),
    );

    expect(results).toEqual([
      {
        sha: "abc123",
        message: "fix parser",
        score: 1,
        pathScore: 1,
        symbolScore: 1,
        matchedFiles: ["src/parsers.ts"],
        matchedSymbols: ["parse"],
        matchedTests: ["parsers > parses"],
      },
    ]);
  });

  it("omits the message property when the commit has none", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("abc123", ["src/parsers.ts"], ["parse"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).not.toHaveProperty("message");
    expect(Object.keys(result).sort()).toEqual(
      ["matchedFiles", "matchedSymbols", "matchedTests", "pathScore", "score", "sha", "symbolScore"].sort(),
    );
  });

  it("scores a path-only match with the path weight", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("path-only", ["src/parsers.ts"], ["unrelatedSymbol"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({
      score: 0.6,
      pathScore: 1,
      symbolScore: 0,
      matchedFiles: ["src/parsers.ts"],
      matchedSymbols: [],
      matchedTests: ["t1"],
    });
  });

  it("scores a symbol-only match with the symbol weight", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("sym-only", ["lib/other.ts"], ["parse"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({
      score: 0.4,
      pathScore: 0,
      symbolScore: 1,
      matchedFiles: [],
      matchedSymbols: ["parse"],
      matchedTests: ["t1"],
    });
  });

  it("matches qualified symbols from both sides", () => {
    const results = rankAutoBisectSuspects(
      [
        commit("py", ["app/math.py"], ["divide"]),
        commit("ts", ["lib/other.ts"], ["Parser.parse"]),
        commit("short", ["lib/other.ts"], ["parse"]),
      ],
      trace(entry("t1", NODE_STACK), entry("t2", PYTHON_STACK)),
    );

    expect(results).toEqual([
      expect.objectContaining({
        sha: "py",
        score: 0.5,
        pathScore: 0.5,
        symbolScore: 0.5,
        matchedSymbols: ["divide"],
        matchedTests: ["t2"],
      }),
      expect.objectContaining({
        sha: "short",
        score: 0.2,
        pathScore: 0,
        symbolScore: 0.5,
        matchedFiles: [],
        matchedSymbols: ["parse"],
        matchedTests: ["t1"],
      }),
      expect.objectContaining({
        sha: "ts",
        score: 0.2,
        pathScore: 0,
        symbolScore: 0.5,
        matchedSymbols: ["Parser.parse"],
        matchedTests: ["t1"],
      }),
    ]);
  });

  it("gives same-directory overlap a partial path score", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("dir", ["src/types.ts", "src/index.ts", "docs/readme.md"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({
      score: 0.15,
      pathScore: 0.25,
      symbolScore: 0,
      matchedFiles: ["src/index.ts", "src/types.ts"],
      matchedTests: ["t1"],
    });
  });

  it("prefers an exact path over same-directory matches", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("mix", ["src/types.ts", "src/parsers.ts"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result.pathScore).toBe(1);
    expect(result.matchedFiles).toEqual(["src/parsers.ts"]);
  });

  it("collects every equally strong file match", () => {
    const stack = ["    at a (/ci/repo/src/a.ts:1:1)", "    at b (/ci/repo/src/b.ts:2:2)"].join("\n");
    const [result] = rankAutoBisectSuspects(
      [commit("both", ["src/a.ts", "src/b.ts", "src/c.ts"])],
      trace(entry("t1", stack)),
    );
    expect(result).toMatchObject({
      pathScore: 1,
      matchedFiles: ["src/a.ts", "src/b.ts"],
    });
  });

  it("averages across trace entries so broadly implicated commits rank first", () => {
    const traces = trace(entry("a", "    at f (/r/src/a.ts:1:1)"), entry("b", "    at g (/r/src/b.ts:1:1)"));
    const results = rankAutoBisectSuspects(
      [commit("one", ["src/a.ts"]), commit("both", ["src/a.ts", "src/b.ts"])],
      traces,
    );

    expect(results.map((r) => [r.sha, r.score, r.pathScore, r.matchedTests])).toEqual([
      ["both", 0.6, 1, ["a", "b"]],
      // `one` matches `a` exactly and `b` only by sharing the `src` directory.
      ["one", 0.375, 0.625, ["a", "b"]],
    ]);
  });

  it("ranks the single most suspicious commit first in a realistic bisect range", () => {
    const results = rankAutoBisectSuspects(
      [
        commit("c1", ["README.md", "docs/guide.md"]),
        commit("c2", ["src/parsers.ts", "tests/parsers.test.ts"], ["parse", "parseDate"], "tighten parser"),
        commit("c3", ["src/types.ts"]),
        commit("c4", ["src/parsers.ts"], ["formatDuration"]),
        commit("c5", ["app/math.py"], ["divide"]),
      ],
      trace(entry("parsers > parses", NODE_STACK)),
    );

    expect(shas(results)).toEqual(["c2", "c4", "c3", "c1", "c5"]);
    expect(results.map((r) => r.score)).toEqual([1, 0.6, 0.15, 0, 0]);
  });
});

describe("rankAutoBisectSuspects: edge cases", () => {
  it("returns an empty list when there are no commits", () => {
    expect(rankAutoBisectSuspects([], trace(entry("t1", NODE_STACK)))).toEqual([]);
    expect(rankAutoBisectSuspects([], trace())).toEqual([]);
  });

  it("gives every commit a zero score when the trace has no entries", () => {
    const results = rankAutoBisectSuspects(
      [commit("b", ["src/parsers.ts"], ["parse"]), commit("a", ["src/other.ts"])],
      trace(),
    );
    expect(results).toEqual([
      { sha: "a", score: 0, pathScore: 0, symbolScore: 0, matchedFiles: [], matchedSymbols: [], matchedTests: [] },
      { sha: "b", score: 0, pathScore: 0, symbolScore: 0, matchedFiles: [], matchedSymbols: [], matchedTests: [] },
    ]);
  });

  it("gives every commit a zero score when the trace has no application frames", () => {
    const results = rankAutoBisectSuspects(
      [commit("a", ["src/parsers.ts"], ["parse"])],
      trace(entry("t1", "AssertionError: boom\n    at x (node:internal/fs:1:1)\n    at y (/r/node_modules/x/y.js:1:1)")),
    );
    expect(results).toEqual([
      { sha: "a", score: 0, pathScore: 0, symbolScore: 0, matchedFiles: [], matchedSymbols: [], matchedTests: [] },
    ]);
  });

  it("does not match on partial path segments or suffix-only names", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("x", ["rc/parsers.ts", "rs/parsers.ts", "xparsers.ts", "vitest/dist/runner.js"], ["<anonymous>"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({
      score: 0,
      pathScore: 0,
      symbolScore: 0,
      matchedFiles: [],
      matchedSymbols: [],
      matchedTests: [],
    });
  });

  it("matches a sibling file in the same directory even when the frame sits deeper", () => {
    const stack = "    at f (/r/src/a/b.ts:1:1)";
    const [sameDir] = rankAutoBisectSuspects([commit("d", ["src/a/x.ts"])], trace(entry("t1", stack)));
    expect(sameDir).toMatchObject({ pathScore: 0.25, matchedFiles: ["src/a/x.ts"] });
  });

  it("gives no directory credit to a single-segment changed path", () => {
    // `src` has an empty dirname, so it can only ever match exactly; it must
    // not count as the directory of the frame's `src/a/b.ts`.
    const stack = "    at f (/r/src/a/b.ts:1:1)";
    const [result] = rankAutoBisectSuspects([commit("d", ["src"])], trace(entry("t1", stack)));
    expect(result).toMatchObject({ pathScore: 0, matchedFiles: [], matchedTests: [] });
  });

  it("does not match a bare filename outside the same directory", () => {
    const stack = "    at f (/r/src/deep/b.ts:1:1)";
    const [result] = rankAutoBisectSuspects([commit("d", ["other/b.ts"])], trace(entry("t1", stack)));
    expect(result).toMatchObject({ pathScore: 0, matchedFiles: [] });
  });

  it("normalizes commit paths and ignores blank files and symbols", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("n", [".\\src\\parsers.ts", "./src/parsers.ts", "  "], ["", " parse ", "  "])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({
      score: 1,
      pathScore: 1,
      symbolScore: 1,
      matchedFiles: ["src/parsers.ts"],
      matchedSymbols: ["parse"],
    });
  });

  it("treats a missing or empty symbols or files list as no evidence", () => {
    const noSymbols = commit("no-sym", ["src/parsers.ts"]);
    const emptySymbols = commit("empty-sym", ["src/parsers.ts"], []);
    const noFiles = commit("no-files", [], ["parse"]);
    const results = rankAutoBisectSuspects(
      [noSymbols, emptySymbols, noFiles],
      trace(entry("t1", NODE_STACK)),
    );
    expect(results.map((r) => [r.sha, r.score, r.symbolScore])).toEqual([
      ["empty-sym", 0.6, 0],
      ["no-sym", 0.6, 0],
      ["no-files", 0.4, 1],
    ]);
  });

  it("counts a symbol match only once per trace entry", () => {
    const stack = [
      "    at parse (/ci/repo/lib/a.ts:1:1)",
      "    at Parser.parse (/ci/repo/lib/b.ts:2:2)",
      "    at parse (/ci/repo/lib/c.ts:3:3)",
    ].join("\n");
    const [result] = rankAutoBisectSuspects(
      [commit("multi", ["vendor/z.js"], ["Parser.parse", "parse"])],
      trace(entry("t1", stack)),
    );
    // No path evidence (different directories), so the whole score comes from the symbol hit.
    expect(result).toMatchObject({
      score: 0.4,
      pathScore: 0,
      symbolScore: 1,
      matchedSymbols: ["Parser.parse", "parse"],
    });
  });

  it("ignores ignored frame symbols even when a commit changed them", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("ignored", ["unrelated.ts"], ["<anonymous>", "<module>", "Object.<anonymous>"])],
      trace(entry("t1", NODE_STACK)),
    );
    expect(result).toMatchObject({ symbolScore: 0, matchedSymbols: [], matchedTests: [] });
  });

  it("sorts by score descending, then sha ascending", () => {
    const results = rankAutoBisectSuspects(
      [
        commit("d", ["other/x.ts"]),
        commit("b", ["src/parsers.ts"]),
        commit("a", ["src/parsers.ts"]),
        commit("c", ["src/types.ts"]),
      ],
      trace(entry("t1", NODE_STACK)),
    );

    expect(results.map((r) => [r.sha, r.score])).toEqual([
      ["a", 0.6],
      ["b", 0.6],
      ["c", 0.15],
      ["d", 0],
    ]);
  });

  it("breaks score ties using ordinal comparison, not locale collation", () => {
    const results = rankAutoBisectSuspects(
      [commit("B", ["src/parsers.ts"]), commit("a", ["src/parsers.ts"]), commit("A", ["src/parsers.ts"])],
      trace(entry("t1", NODE_STACK)),
    );
    // Ordinal order puts uppercase before lowercase and shorter prefixes first.
    expect(shas(results)).toEqual(["A", "B", "a"]);
  });

  it("is deterministic regardless of input order and does not mutate inputs", () => {
    const commits = Object.freeze([
      Object.freeze({
        sha: "x",
        files: Object.freeze(["src/types.ts", "src/index.ts"]),
        symbols: Object.freeze(["parse", "runCase"]),
      }),
      Object.freeze({
        sha: "y",
        files: Object.freeze(["src/parsers.ts"]),
        symbols: Object.freeze(["parse"]),
      }),
    ]);
    const first = rankAutoBisectSuspects(
      commits,
      trace(entry("t2", NODE_STACK), entry("t1", NODE_STACK)),
    );
    const second = rankAutoBisectSuspects(
      [commit("y", ["src/parsers.ts"], ["parse"]), commit("x", ["src/index.ts", "src/types.ts"], ["runCase", "parse"])],
      trace(entry("t1", NODE_STACK), entry("t2", NODE_STACK)),
    );

    expect(first).toEqual(second);
    expect(shas(first)).toEqual(["y", "x"]);
    expect(first[1].matchedSymbols).toEqual(["parse", "runCase"]);
    expect(first[1].matchedTests).toEqual(["t1", "t2"]);
    expect(first[1].matchedFiles).toEqual(["src/index.ts", "src/types.ts"]);
    // Original input order is untouched.
    expect(commits.map((c) => c.sha)).toEqual(["x", "y"]);
  });

  it("keeps the same relative order when extra unrelated commits are inserted", () => {
    const traceA = trace(entry("t1", NODE_STACK));
    const base = rankAutoBisectSuspects(
      [commit("p", ["src/parsers.ts"], ["parse"]), commit("q", ["src/types.ts"])],
      traceA,
    );
    const extended = rankAutoBisectSuspects(
      [commit("z", ["docs/readme.md"]), commit("p", ["src/parsers.ts"], ["parse"]), commit("q", ["src/types.ts"])],
      traceA,
    );
    expect(shas(extended)).toEqual(["p", "q", "z"]);
    expect(extended.slice(0, 2)).toEqual(base);
  });

  it("reflects duplicate entries in the trace by weighting the shared evidence", () => {
    const shared = entry("a", "    at f (/r/src/a.ts:1:1)");
    const other = entry("b", "    at g (/r/src/b.ts:1:1)");
    const results = rankAutoBisectSuspects(
      [commit("a-only", ["src/a.ts"]), commit("b-only", ["src/b.ts"])],
      trace(shared, shared, other),
    );
    // a-only matches 2 of 3 entries exactly; b-only matches 1 of 3 exactly and
    // the other 2 only by sharing the `src` directory.
    expect(results.map((r) => [r.sha, r.score, r.pathScore, r.matchedTests])).toEqual([
      ["a-only", 0.45, 0.75, ["a", "b"]],
      ["b-only", 0.3, 0.5, ["a", "b"]],
    ]);
  });

  it("cleans symbol prefixes and aliases in stack frames", () => {
    const stack = [
      "    at async parse (/r/src/parsers.ts:1:1)",
      "    at new Widget (C:\\repo\\src\\widget.ts:9:3)",
      "    at Foo.bar [as baz] (src/foo.ts:5:1)",
    ].join("\n");
    const results = rankAutoBisectSuspects(
      [
        commit("alias", ["unrelated.ts"], ["baz"]),
        commit("cleaned", ["unrelated.ts"], ["parse"]),
        commit("ctor", ["unrelated.ts"], ["Widget"]),
      ],
      trace(entry("t1", stack)),
    );
    expect(results.map((r) => [r.sha, r.symbolScore, r.matchedSymbols])).toEqual([
      ["cleaned", 1, ["parse"]],
      ["ctor", 1, ["Widget"]],
      ["alias", 0, []],
    ]);
  });

  it("rounds scores to four decimal places", () => {
    const stack = "    at f (/r/src/a.ts:1:1)";
    const results = rankAutoBisectSuspects(
      [commit("one", ["src/a.ts"])],
      trace(entry("t1", stack), entry("t2", stack), entry("t3", stack)),
    );
    expect(results[0].pathScore).toBeCloseTo(1, 10);
    expect(results[0].score).toBe(0.6);
  });

  it("rounds fractional averages consistently", () => {
    const stack = "    at f (/r/src/a.ts:1:1)";
    const results = rankAutoBisectSuspects(
      [commit("one", ["src/a.ts"])],
      trace(entry("t1", stack), entry("t2", "AssertionError: none"), entry("t3", "AssertionError: none")),
    );
    expect(results[0].pathScore).toBe(0.3333);
    expect(results[0].score).toBe(0.2);
  });
});

describe("rankAutoBisectSuspects: custom weights", () => {
  it("accepts weight overrides", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("c", ["src/parsers.ts"], ["parse"])],
      trace(entry("t1", NODE_STACK)),
      { pathWeight: 0.25, symbolWeight: 0.75 },
    );
    expect(result.score).toBe(1);
  });

  it("allows zeroing one axis", () => {
    const stack = "    at f (/r/src/a.ts:1:1)";
    const results = rankAutoBisectSuspects(
      [commit("sym", ["other.ts"], ["f"]), commit("path", ["src/a.ts"])],
      trace(entry("t1", stack)),
      { pathWeight: 0, symbolWeight: 1 },
    );
    expect(results.map((r) => [r.sha, r.score])).toEqual([
      ["sym", 1],
      ["path", 0],
    ]);
  });

  it("rejects negative or non-finite weight overrides", () => {
    expect(() => rankAutoBisectSuspects([], trace(), { pathWeight: -1 })).toThrow(RangeError);
    expect(() => rankAutoBisectSuspects([], trace(), { symbolWeight: Number.NaN })).toThrow(RangeError);
    expect(() => rankAutoBisectSuspects([], trace(), { pathWeight: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});

describe("rankAutoBisectSuspects: input validation", () => {
  it("rejects malformed commits", () => {
    const t = trace(entry("t1", NODE_STACK));
    expect(() => rankAutoBisectSuspects("nope" as unknown as SuspectCommit[], t)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([null as unknown as SuspectCommit], t)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([{ sha: "", files: [] }], t)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([{ sha: "  ", files: [] }], t)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([{ sha: "a" } as unknown as SuspectCommit], t)).toThrow(TypeError);
    expect(
      () => rankAutoBisectSuspects([{ sha: "a", files: [], symbols: "parse" as unknown as string[] }], t),
    ).toThrow(TypeError);
  });

  it("rejects malformed traces", () => {
    expect(() => rankAutoBisectSuspects([], null as unknown as BisectTrace)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([], {} as unknown as BisectTrace)).toThrow(TypeError);
    expect(() => rankAutoBisectSuspects([], { entries: [null] } as unknown as BisectTrace)).toThrow(TypeError);
    expect(
      () => rankAutoBisectSuspects([], { entries: [{ testId: "t1", stack: 42 }] } as unknown as BisectTrace),
    ).toThrow(TypeError);
    expect(
      () => rankAutoBisectSuspects([], { entries: [{ testId: 7, stack: "" }] } as unknown as BisectTrace),
    ).toThrow(TypeError);
  });

  it("accepts an empty stack string as a trace entry with no evidence", () => {
    const [result] = rankAutoBisectSuspects(
      [commit("a", ["src/parsers.ts"], ["parse"])],
      trace(entry("t1", "")),
    );
    expect(result).toEqual({
      sha: "a",
      score: 0,
      pathScore: 0,
      symbolScore: 0,
      matchedFiles: [],
      matchedSymbols: [],
      matchedTests: [],
    });
  });
});
