import { describe, expect, it } from "vitest";
import {
  BIN_USAGE,
  COMMAND_USAGE,
  COMMANDS,
  EXIT_FAILURES,
  EXIT_OK,
  EXIT_USAGE,
  runBin,
} from "../src/bin_entry.js";
import type { BinIo } from "../src/bin_entry.js";
import { USAGE } from "../src/cli.js";
import { COMMENT_MARKER } from "../src/comment.js";

const VITEST_LOG = [
  " FAIL  src/foo.test.ts > adds > numbers",
  "AssertionError: expected 1 to be 2",
  " ❯ src/foo.test.ts:3:5",
  "",
].join("\n");

const CLEAN_LOG = "All tests passed\n";

interface FakeIo extends BinIo {
  out: string;
  err: string;
  appended: Record<string, string>;
}

function fakeIo(files: Record<string, string> = {}, stdin = ""): FakeIo {
  const io: FakeIo = {
    out: "",
    err: "",
    appended: {},
    stdout(text) {
      io.out += text;
    },
    stderr(text) {
      io.err += text;
    },
    async readFile(path) {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    },
    async readStdin() {
      return stdin;
    },
    async appendFile(path, text) {
      io.appended[path] = (io.appended[path] ?? "") + text;
    },
  };
  return io;
}

describe("runBin routing", () => {
  it("exposes the five subcommands in a fixed order", () => {
    expect(COMMANDS).toEqual(["triage", "action", "sarif", "comment", "badge"]);
  });

  it.each([["--help"], ["-h"], ["help"]])("prints top-level usage for %s", async (flag) => {
    const io = fakeIo();
    expect(await runBin([flag], io, {})).toBe(EXIT_OK);
    expect(io.out).toBe(BIN_USAGE);
    expect(io.err).toBe("");
  });

  it("fails with usage when no command is given", async () => {
    const io = fakeIo();
    expect(await runBin([], io, {})).toBe(EXIT_USAGE);
    expect(io.out).toBe("");
    expect(io.err).toBe(`error: missing command\n\n${BIN_USAGE}`);
  });

  it("rejects unknown commands", async () => {
    const io = fakeIo();
    expect(await runBin(["deploy"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toContain("error: unknown command: deploy");
    expect(io.err).toContain(BIN_USAGE);
  });

  it("treats a leading option other than help as an unknown command", async () => {
    const io = fakeIo();
    expect(await runBin(["--json", "triage"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toContain("unknown command: --json");
  });

  it.each(["action", "sarif", "comment", "badge"] as const)("prints %s help", async (command) => {
    const io = fakeIo();
    expect(await runBin([command, "--help"], io, {})).toBe(EXIT_OK);
    expect(io.out).toBe(COMMAND_USAGE[command]);
    expect(io.err).toBe("");
  });

  it.each(["sarif", "comment", "badge", "action"])("rejects unknown options for %s", async (command) => {
    const io = fakeIo();
    expect(await runBin([command, "--bogus"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toBe(`error: Unknown option: --bogus\n\n${COMMAND_USAGE[command as "sarif"]}`);
    expect(io.out).toBe("");
  });

  it("is deterministic across repeated runs", async () => {
    const runs = await Promise.all(
      [0, 1].map(async () => {
        const io = fakeIo({ "ci.log": VITEST_LOG });
        const code = await runBin(["sarif", "ci.log"], io, {});
        return { code, out: io.out };
      }),
    );
    expect(runs[0]).toEqual(runs[1]);
  });
});

describe("triage", () => {
  it("delegates help to the triage CLI", async () => {
    const io = fakeIo();
    expect(await runBin(["triage", "--help"], io, {})).toBe(EXIT_OK);
    expect(io.out).toBe(USAGE);
  });

  it("renders Markdown by default", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["triage", "ci.log"], io, {})).toBe(EXIT_OK);
    expect(io.out).toContain("## PR Triage Summary");
    expect(io.out).toContain("src/foo.test.ts");
  });

  it("maps --json to JSON output", async () => {
    const io = fakeIo({}, VITEST_LOG);
    expect(await runBin(["triage", "--json"], io, {})).toBe(EXIT_OK);
    const parsed = JSON.parse(io.out);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].file).toBe("src/foo.test.ts");
  });

  it("exits 1 on failures with --fail-on-failures", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["triage", "--fail-on-failures", "ci.log"], io, {})).toBe(EXIT_FAILURES);
  });

  it("exits 2 for usage errors", async () => {
    const io = fakeIo();
    expect(await runBin(["triage", "--nope"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toContain("Unknown option: --nope");
  });
});

describe("action", () => {
  it("prints the step summary and appends it to GITHUB_STEP_SUMMARY", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    const env = { "INPUT_LOG-PATH": "ci.log", GITHUB_STEP_SUMMARY: "summary.md" };
    expect(await runBin(["action"], io, env)).toBe(EXIT_FAILURES);
    expect(io.out).toContain("## PR Triage");
    expect(io.appended["summary.md"]).toBe(io.out);
    expect(io.err).toBe("");
  });

  it("emits the full result as JSON with --json", async () => {
    const io = fakeIo({ "ci.log": CLEAN_LOG });
    expect(await runBin(["action", "--json"], io, { "INPUT_LOG-PATH": "ci.log" })).toBe(EXIT_OK);
    const parsed = JSON.parse(io.out);
    expect(parsed.exitCode).toBe(EXIT_OK);
    expect(parsed.failures).toEqual([]);
    expect(parsed.error).toBeNull();
  });

  it("exits 0 when fail-on is never", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    const env = { "INPUT_LOG-PATH": "ci.log", "INPUT_FAIL-ON": "never" };
    expect(await runBin(["action"], io, env)).toBe(EXIT_OK);
  });

  it("reports missing inputs on stderr with exit 2", async () => {
    const io = fakeIo();
    expect(await runBin(["action"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toBe("error: Input required and not supplied: log-path\n");
    expect(io.out).toContain("Triage could not run");
  });

  it("rejects positional arguments and --fail-on-failures", async () => {
    const extra = fakeIo();
    expect(await runBin(["action", "ci.log"], extra, {})).toBe(EXIT_USAGE);
    expect(extra.err).toContain("Unexpected extra argument: ci.log");

    const failFlag = fakeIo();
    expect(await runBin(["action", "--fail-on-failures"], failFlag, {})).toBe(EXIT_USAGE);
    expect(failFlag.err).toContain("action does not accept --fail-on-failures");
  });
});

describe("sarif", () => {
  it("prints a SARIF log with one result per finding", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["sarif", "ci.log"], io, {})).toBe(EXIT_OK);
    const log = JSON.parse(io.out);
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0].results).toHaveLength(1);
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe("src/foo.test.ts");
  });

  it("accepts --json without changing the output", async () => {
    const plain = fakeIo({ "ci.log": VITEST_LOG });
    const withJson = fakeIo({ "ci.log": VITEST_LOG });
    await runBin(["sarif", "ci.log"], plain, {});
    await runBin(["sarif", "--json", "ci.log"], withJson, {});
    expect(withJson.out).toBe(plain.out);
  });

  it("reads stdin for '-' and emits no results for a clean log", async () => {
    const io = fakeIo({}, CLEAN_LOG);
    expect(await runBin(["sarif", "-", "--fail-on-failures"], io, {})).toBe(EXIT_OK);
    expect(JSON.parse(io.out).runs[0].results).toEqual([]);
  });

  it("exits 1 on failures with --fail-on-failures", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["sarif", "--fail-on-failures", "ci.log"], io, {})).toBe(EXIT_FAILURES);
  });
});

describe("comment", () => {
  it("prints a sticky comment body", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["comment", "ci.log"], io, {})).toBe(EXIT_OK);
    expect(io.out.startsWith(`${COMMENT_MARKER}\n`)).toBe(true);
    expect(io.out).toContain("src/foo.test.ts");
  });

  it("wraps the body in JSON with --json", async () => {
    const plain = fakeIo({ "ci.log": VITEST_LOG });
    const withJson = fakeIo({ "ci.log": VITEST_LOG });
    await runBin(["comment", "ci.log"], plain, {});
    await runBin(["comment", "--json", "ci.log"], withJson, {});
    expect(JSON.parse(withJson.out)).toEqual({ body: plain.out });
  });
});

describe("badge", () => {
  it("prints a failing SVG badge", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["badge", "ci.log"], io, {})).toBe(EXIT_OK);
    expect(io.out.startsWith("<svg")).toBe(true);
    expect(io.out).toContain("1 failure");
    expect(io.out.endsWith("</svg>\n")).toBe(true);
  });

  it("prints the shields endpoint with --json", async () => {
    const failing = fakeIo({ "ci.log": VITEST_LOG });
    await runBin(["badge", "--json", "ci.log"], failing, {});
    expect(JSON.parse(failing.out)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "1 failure",
      color: "red",
    });

    const passing = fakeIo({}, CLEAN_LOG);
    await runBin(["badge", "--json"], passing, {});
    expect(JSON.parse(passing.out)).toMatchObject({ message: "passing", color: "brightgreen" });
  });

  it("exits 1 on failures with --fail-on-failures", async () => {
    const io = fakeIo({ "ci.log": VITEST_LOG });
    expect(await runBin(["badge", "ci.log", "--fail-on-failures"], io, {})).toBe(EXIT_FAILURES);
  });
});

describe("log input errors", () => {
  it("reports an unreadable log file without usage text", async () => {
    const io = fakeIo();
    expect(await runBin(["comment", "missing.log"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toBe("error: could not read missing.log: ENOENT: missing.log\n");
    expect(io.out).toBe("");
  });

  it("rejects a second positional argument", async () => {
    const io = fakeIo();
    expect(await runBin(["badge", "a.log", "b.log"], io, {})).toBe(EXIT_USAGE);
    expect(io.err).toContain("Unexpected extra argument: b.log");
  });
});
