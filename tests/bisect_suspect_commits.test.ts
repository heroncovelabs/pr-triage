import { describe, expect, it } from "vitest";
import { parseStackFrames, rankSuspectCommits } from "../src/bisect_suspect_commits.js";
import type { FailingTrace, SuspectCommit } from "../src/bisect_suspect_commits.js";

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

function commit(sha: string, files: string[], symbols?: string[]): SuspectCommit {
  return { sha, files, symbols };
}

function trace(testId: string, stack: string): FailingTrace {
  return { testId, stack };
}

describe("parseStackFrames", () => {
  it("parses V8 frames and skips internals and node_modules", () => {
    expect(parseStackFrames(NODE_STACK)).toEqual([
      { file: "/ci/repo/src/parsers.ts", line: 42, symbol: "Parser.parse" },
      { file: "/ci/repo/tests/parsers.test.ts", line: 10, symbol: "runCase" },
      { file: "/ci/repo/tests/parsers.test.ts", line: 3 },
    ]);
  });

  it("parses anonymous V8 frames, file URLs, and Windows separators", () => {
    const stack = [
      "    at file:///ci/repo/src/a.ts:1:2",
      "    at new Widget (C:\\repo\\src\\widget.ts:9:3)",
      "    at Foo.bar [as baz] (src/foo.ts:5:1)",
    ].join("\r\n");
    expect(parseStackFrames(stack)).toEqual([
      { file: "/ci/repo/src/a.ts", line: 1 },
      { file: "C:/repo/src/widget.ts", line: 9, symbol: "Widget" },
      { file: "src/foo.ts", line: 5, symbol: "Foo.bar" },
    ]);
  });

  it("parses Python frames and ignores module-level symbols", () => {
    const stack = `${PYTHON_STACK}\n  File "main.py", line 1, in <module>`;
    expect(parseStackFrames(stack)).toEqual([
      { file: "/ci/repo/app/math.py", line: 7, symbol: "divide" },
      { file: "main.py", line: 1 },
    ]);
  });

  it("returns no frames for empty or frameless text", () => {
    expect(parseStackFrames("")).toEqual([]);
    expect(parseStackFrames("AssertionError: nope\n  expected true")).toEqual([]);
  });
});

describe("rankSuspectCommits", () => {
  it("scores an exact path and symbol match at 1.0", () => {
    const [result] = rankSuspectCommits(
      [commit("abc", ["src/parsers.ts"], ["parse"])],
      [trace("parsers > parses", NODE_STACK)],
    );

    expect(result).toEqual({
      sha: "abc",
      score: 1,
      pathScore: 1,
      symbolScore: 1,
      matchedFiles: ["src/parsers.ts"],
      matchedSymbols: ["parse"],
      matchedTests: ["parsers > parses"],
    });
  });

  it("matches qualified symbols and Python traces", () => {
    const results = rankSuspectCommits(
      [
        commit("py", ["app/math.py"], ["divide"]),
        commit("ts", ["lib/other.ts"], ["Parser.parse"]),
      ],
      [trace("t1", NODE_STACK), trace("t2", PYTHON_STACK)],
    );

    expect(results).toEqual([
      expect.objectContaining({
        sha: "py",
        score: 0.5,
        pathScore: 0.5,
        symbolScore: 0.5,
        matchedTests: ["t2"],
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
    const [result] = rankSuspectCommits(
      [commit("dir", ["src/types.ts", "src/index.ts", "docs/readme.md"])],
      [trace("t1", NODE_STACK)],
    );

    expect(result).toMatchObject({
      score: 0.15,
      pathScore: 0.25,
      symbolScore: 0,
      matchedFiles: ["src/index.ts", "src/types.ts"],
    });
  });

  it("prefers an exact path over same-directory matches", () => {
    const [result] = rankSuspectCommits(
      [commit("mix", ["src/types.ts", "src/parsers.ts"])],
      [trace("t1", NODE_STACK)],
    );

    expect(result.pathScore).toBe(1);
    expect(result.matchedFiles).toEqual(["src/parsers.ts"]);
  });

  it("does not match on partial path segments or ignored frames", () => {
    const [result] = rankSuspectCommits(
      [commit("x", ["rc/parsers.ts", "vitest/dist/runner.js"], ["<anonymous>", "processTicksAndRejections"])],
      [trace("t1", NODE_STACK)],
    );

    expect(result).toMatchObject({ score: 0, matchedFiles: [], matchedSymbols: [], matchedTests: [] });
  });

  it("averages scores across traces so broadly implicated commits rank first", () => {
    const traces = [
      trace("a", "    at f (/r/src/a.ts:1:1)"),
      trace("b", "    at g (/r/src/b.ts:1:1)"),
    ];
    const results = rankSuspectCommits(
      [commit("one", ["src/a.ts"]), commit("both", ["src/a.ts", "src/b.ts"])],
      traces,
    );

    expect(results.map((r) => [r.sha, r.score, r.matchedTests])).toEqual([
      ["both", 0.6, ["a", "b"]],
      ["one", 0.375, ["a", "b"]],
    ]);
  });

  it("normalizes commit paths and ignores blank files and symbols", () => {
    const [result] = rankSuspectCommits(
      [commit("n", [".\\src\\parsers.ts", "./src/parsers.ts", "  "], ["", " parse "])],
      [trace("t1", NODE_STACK)],
    );

    expect(result).toMatchObject({ score: 1, matchedFiles: ["src/parsers.ts"], matchedSymbols: ["parse"] });
  });

  it("sorts by score descending, then sha ascending", () => {
    const results = rankSuspectCommits(
      [
        commit("d", ["other/x.ts"]),
        commit("b", ["src/parsers.ts"]),
        commit("a", ["src/parsers.ts"]),
        commit("c", ["src/types.ts"]),
      ],
      [trace("t1", NODE_STACK)],
    );

    expect(results.map((r) => [r.sha, r.score])).toEqual([
      ["a", 0.6],
      ["b", 0.6],
      ["c", 0.15],
      ["d", 0],
    ]);
  });

  it("handles empty inputs", () => {
    expect(rankSuspectCommits([], [])).toEqual([]);
    expect(rankSuspectCommits([], [trace("t1", NODE_STACK)])).toEqual([]);
    expect(rankSuspectCommits([commit("a", ["src/parsers.ts"], ["parse"])], [])).toEqual([
      {
        sha: "a",
        score: 0,
        pathScore: 0,
        symbolScore: 0,
        matchedFiles: [],
        matchedSymbols: [],
        matchedTests: [],
      },
    ]);
  });

  it("is deterministic regardless of input order", () => {
    const commits = [commit("x", ["src/types.ts", "src/index.ts"], ["parse", "runCase"])];
    const first = rankSuspectCommits(commits, [trace("t2", NODE_STACK), trace("t1", NODE_STACK)]);
    const second = rankSuspectCommits(
      [commit("x", ["src/index.ts", "src/types.ts"], ["runCase", "parse"])],
      [trace("t1", NODE_STACK), trace("t2", NODE_STACK)],
    );

    expect(first).toEqual(second);
    expect(first[0].matchedSymbols).toEqual(["parse", "runCase"]);
    expect(first[0].matchedTests).toEqual(["t1", "t2"]);
  });
});
