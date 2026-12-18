import { describe, expect, it } from "vitest";
import { buildFindings, parseArgs, runCli, USAGE } from "../src/cli.js";
import type { CliIo } from "../src/cli.js";

const VITEST_LOG = [
  " FAIL  src/foo.test.ts > adds > numbers",
  "AssertionError: expected 1 to be 2",
  " ❯ src/foo.test.ts:3:5",
  "",
].join("\n");

const MIXED_LOG = [
  VITEST_LOG,
  "--- FAIL: TestFetch (5.00s)",
  "    fetch_test.go:12: context deadline exceeded",
  "",
].join("\n");

const NPM_LOG = [
  "npm ERR! code ERESOLVE",
  "npm ERR! ERESOLVE unable to resolve dependency tree",
  "",
].join("\n");

interface FakeIo extends CliIo {
  out: string;
  err: string;
  readPaths: string[];
  stdinReads: number;
}

function fakeIo(files: Record<string, string> = {}, stdin = ""): FakeIo {
  const io: FakeIo = {
    out: "",
    err: "",
    readPaths: [],
    stdinReads: 0,
    stdout(text) {
      io.out += text;
    },
    stderr(text) {
      io.err += text;
    },
    async readFile(path) {
      io.readPaths.push(path);
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return content;
    },
    async readStdin() {
      io.stdinReads++;
      return stdin;
    },
  };
  return io;
}

describe("parseArgs", () => {
  it("uses defaults when no arguments are given", () => {
    expect(parseArgs([])).toEqual({
      format: "markdown",
      diffFiles: null,
      failOnFailures: false,
      help: false,
      logPath: null,
    });
  });

  it("accepts separate and inline option values", () => {
    expect(parseArgs(["--format", "json", "ci.log"])).toMatchObject({ format: "json", logPath: "ci.log" });
    expect(parseArgs(["--format=markdown"])).toMatchObject({ format: "markdown" });
  });

  it("splits, trims and accumulates repeated --diff-files values", () => {
    const options = parseArgs(["--diff-files", " src/a.ts, ,src/b.ts ", "--diff-files=src/c.ts"]);
    expect(options.diffFiles).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  });

  it("treats a lone dash as the stdin log path", () => {
    expect(parseArgs(["-"]).logPath).toBe("-");
  });

  it("rejects invalid usage", () => {
    expect(() => parseArgs(["--format", "xml"])).toThrow(/Invalid --format value: xml/);
    expect(() => parseArgs(["--format"])).toThrow(/Missing value for --format/);
    expect(() => parseArgs(["--diff-files"])).toThrow(/Missing value for --diff-files/);
    expect(() => parseArgs(["--fail-on-failures=yes"])).toThrow(/does not take a value/);
    expect(() => parseArgs(["--verbose"])).toThrow(/Unknown option: --verbose/);
    expect(() => parseArgs(["a.log", "b.log"])).toThrow(/Unexpected extra argument: b.log/);
  });
});

describe("buildFindings", () => {
  it("creates one classified finding per parsed failure", () => {
    expect(buildFindings(MIXED_LOG, null)).toEqual([
      {
        id: "F1",
        category: "code_regression",
        file: "src/foo.test.ts",
        summary: "adds > numbers: AssertionError: expected 1 to be 2",
        confidence: expect.any(Number),
      },
      {
        id: "F2",
        category: "timeout",
        file: "fetch_test.go",
        summary: "TestFetch: context deadline exceeded",
        confidence: 1,
      },
    ]);
  });

  it("falls back to a log-level finding when no test failure is parsed", () => {
    const [finding, ...rest] = buildFindings(NPM_LOG, null);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      id: "F1",
      category: "dependency_or_lockfile",
      summary: "npm ERR! code ERESOLVE",
    });
    expect(finding.file).toBeUndefined();
  });

  it("returns no findings for empty or unrecognised logs", () => {
    expect(buildFindings("", null)).toEqual([]);
    expect(buildFindings("all good\n", null)).toEqual([]);
  });

  it("attaches correlated diff files as related files", () => {
    const findings = buildFindings(MIXED_LOG, ["src/foo.ts", "docs/readme.md"]);
    expect(findings.map((finding) => finding.relatedFiles)).toEqual([["src/foo.ts"], []]);
  });

  it("gives every finding an empty related list for an empty diff", () => {
    const findings = buildFindings(NPM_LOG, []);
    expect(findings[0].relatedFiles).toEqual([]);
  });
});

describe("runCli", () => {
  it("prints usage for --help without reading input", async () => {
    const io = fakeIo();
    expect(await runCli(["--help"], io)).toBe(0);
    expect(io.out).toBe(USAGE);
    expect(io.err).toBe("");
    expect(io.stdinReads).toBe(0);
    expect(await runCli(["-h"], fakeIo())).toBe(0);
  });

  it("reads stdin by default and renders markdown", async () => {
    const io = fakeIo({}, MIXED_LOG);
    expect(await runCli([], io)).toBe(0);
    expect(io.stdinReads).toBe(1);
    expect(io.err).toBe("");
    expect(io.out).toContain("## PR Triage Summary");
    expect(io.out).toContain("**2 findings** across 2 categories.");
    expect(io.out).toContain("### timeout (1)");
    expect(io.out).toContain("| F2 | fetch\\_test.go | 100% | TestFetch: context deadline exceeded | - |");
  });

  it("reads stdin when the log path is a dash", async () => {
    const io = fakeIo({}, VITEST_LOG);
    expect(await runCli(["-"], io)).toBe(0);
    expect(io.stdinReads).toBe(1);
    expect(io.readPaths).toEqual([]);
  });

  it("reads the log from a file and renders json", async () => {
    const io = fakeIo({ "ci.log": MIXED_LOG });
    expect(await runCli(["--format", "json", "ci.log"], io)).toBe(0);
    expect(io.readPaths).toEqual(["ci.log"]);
    expect(io.stdinReads).toBe(0);
    const report = JSON.parse(io.out);
    expect(report.findings.map((f: { id: string }) => f.id)).toEqual(["F1", "F2"]);
    expect(report.findings[1]).toEqual({
      id: "F2",
      category: "timeout",
      file: "fetch_test.go",
      summary: "TestFetch: context deadline exceeded",
      confidence: 1,
    });
  });

  it("includes correlated diff files in the output", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runCli(["ci.log", "--format=json", "--diff-files", "src/foo.ts"], io)).toBe(0);
    expect(JSON.parse(io.out).findings[0].relatedFiles).toEqual(["src/foo.ts"]);
  });

  it("renders the all-clear message for a clean log", async () => {
    const io = fakeIo({}, "Tests  3 passed (3)\n");
    expect(await runCli(["--fail-on-failures"], io)).toBe(0);
    expect(io.out).toBe("## PR Triage Summary\n\n✅ All clear: no findings to report.\n");
  });

  it("exits 1 with --fail-on-failures when failures are found", async () => {
    const io = fakeIo({}, VITEST_LOG);
    expect(await runCli(["--fail-on-failures"], io)).toBe(1);
    expect(io.out).toContain("**1 finding**");
  });

  it("exits 0 without --fail-on-failures even when failures are found", async () => {
    expect(await runCli([], fakeIo({}, VITEST_LOG))).toBe(0);
  });

  it("exits 2 with usage on stderr for bad arguments", async () => {
    const io = fakeIo({}, VITEST_LOG);
    expect(await runCli(["--format", "yaml"], io)).toBe(2);
    expect(io.out).toBe("");
    expect(io.err).toContain("error: Invalid --format value: yaml");
    expect(io.err).toContain(USAGE);
    expect(io.stdinReads).toBe(0);
  });

  it("exits 2 when the log file cannot be read", async () => {
    const io = fakeIo();
    expect(await runCli(["missing.log"], io)).toBe(2);
    expect(io.out).toBe("");
    expect(io.err).toBe("error: could not read missing.log: ENOENT: no such file, open 'missing.log'\n");
  });

  it("exits 2 when stdin cannot be read", async () => {
    const io = fakeIo();
    io.readStdin = async () => {
      throw new Error("stream closed");
    };
    expect(await runCli([], io)).toBe(2);
    expect(io.err).toBe("error: could not read stdin: stream closed\n");
  });

  it("produces identical output for identical input", async () => {
    const first = fakeIo({}, MIXED_LOG);
    const second = fakeIo({}, MIXED_LOG);
    await runCli(["--diff-files", "src/foo.ts"], first);
    await runCli(["--diff-files", "src/foo.ts"], second);
    expect(first.out).toBe(second.out);
  });
});
