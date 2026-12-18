import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG_FILE_NAME,
  ConfigError,
  defaultTriageConfig,
  loadTriageConfig,
  parseTriageConfig,
  type ConfigLoaderIo,
} from "../src/config_loader.js";

function parse(value: unknown): ReturnType<typeof parseTriageConfig> {
  return parseTriageConfig(JSON.stringify(value));
}

function expectError(value: unknown, message: string): void {
  expect(() => parse(value)).toThrow(ConfigError);
  expect(() => parse(value)).toThrow(message);
}

describe("parseTriageConfig", () => {
  it("parses a full config", () => {
    const config = parse({
      ignore: ["vendor/**", "docs/*.md"],
      knownFlakes: ["ECONNRESET", "timed out after \\d+ms"],
      failPolicy: "error",
      codeOwners: [
        { pattern: "src/parsers/**", owners: ["@org/parsers", "@alice"] },
        { pattern: "*.md", owners: ["docs@example.com"] },
      ],
    });
    expect(config.ignore).toEqual(["vendor/**", "docs/*.md"]);
    expect(config.knownFlakes.map((re) => re.source)).toEqual(["ECONNRESET", "timed out after \\d+ms"]);
    expect(config.knownFlakes[1].test("request timed out after 500ms")).toBe(true);
    expect(config.failPolicy).toBe("error");
    expect(config.codeOwners).toEqual([
      { pattern: "src/parsers/**", owners: ["@org/parsers", "@alice"] },
      { pattern: "*.md", owners: ["docs@example.com"] },
    ]);
  });

  it("fills defaults for an empty object", () => {
    expect(parse({})).toEqual(defaultTriageConfig());
    expect(defaultTriageConfig()).toEqual({ ignore: [], knownFlakes: [], failPolicy: "any", codeOwners: [] });
  });

  it("accepts every fail policy", () => {
    for (const policy of ["any", "error", "never"]) {
      expect(parse({ failPolicy: policy }).failPolicy).toBe(policy);
    }
  });

  it("returns independent default objects", () => {
    const first = parse({});
    first.ignore.push("x");
    expect(parse({}).ignore).toEqual([]);
  });

  it("rejects invalid JSON", () => {
    expect(() => parseTriageConfig("{ ignore: [] }")).toThrow(/^\.pr-triage\.json: invalid JSON: /);
  });

  it("rejects non-object top-level values", () => {
    expectError([], ".pr-triage.json: top-level value must be an object, got array");
    expectError(null, ".pr-triage.json: top-level value must be an object, got null");
    expectError("x", ".pr-triage.json: top-level value must be an object, got string");
  });

  it("rejects unknown top-level keys", () => {
    expectError(
      { ignores: [] },
      '.pr-triage.json: unknown key "ignores" (allowed: ignore, knownFlakes, failPolicy, codeOwners)',
    );
  });

  it("validates ignore globs", () => {
    expectError({ ignore: "vendor/**" }, ".pr-triage.json: ignore must be an array, got string");
    expectError({ ignore: ["a", 3] }, ".pr-triage.json: ignore[1] must be a string, got number");
    expectError({ ignore: ["  "] }, ".pr-triage.json: ignore[0] must not be empty");
    expectError({ ignore: [" a"] }, ".pr-triage.json: ignore[0] must not have leading or trailing whitespace");
    expectError({ ignore: ["a", "a"] }, '.pr-triage.json: ignore[1] duplicates "a"');
  });

  it("validates known flake regexes", () => {
    expectError({ knownFlakes: {} }, ".pr-triage.json: knownFlakes must be an array, got object");
    expectError({ knownFlakes: [null] }, ".pr-triage.json: knownFlakes[0] must be a string, got null");
    expectError({ knownFlakes: ["ok", "(unclosed"] }, ".pr-triage.json: knownFlakes[1] is not a valid regular expression: ");
  });

  it("validates the fail policy", () => {
    expectError({ failPolicy: "always" }, '.pr-triage.json: failPolicy must be one of "any", "error", "never", got "always"');
    expectError({ failPolicy: true }, "failPolicy must be one of \"any\", \"error\", \"never\", got boolean");
  });

  it("validates code-owner routes", () => {
    expectError({ codeOwners: {} }, ".pr-triage.json: codeOwners must be an array, got object");
    expectError({ codeOwners: ["src/**"] }, ".pr-triage.json: codeOwners[0] must be an object, got string");
    expectError(
      { codeOwners: [{ pattern: "a", owners: ["@x"], team: "y" }] },
      '.pr-triage.json: unknown key "team" in codeOwners[0] (allowed: pattern, owners)',
    );
    expectError({ codeOwners: [{ owners: ["@x"] }] }, ".pr-triage.json: codeOwners[0].pattern is required");
    expectError({ codeOwners: [{ pattern: "a" }] }, ".pr-triage.json: codeOwners[0].owners is required");
    expectError({ codeOwners: [{ pattern: "", owners: ["@x"] }] }, ".pr-triage.json: codeOwners[0].pattern must not be empty");
    expectError({ codeOwners: [{ pattern: "a", owners: [] }] }, ".pr-triage.json: codeOwners[0].owners must list at least one owner");
    expectError(
      { codeOwners: [{ pattern: "a", owners: "@x" }] },
      ".pr-triage.json: codeOwners[0].owners must be an array, got string",
    );
    expectError(
      { codeOwners: [{ pattern: "a", owners: ["@x", "@x"] }] },
      '.pr-triage.json: codeOwners[0].owners[1] duplicates "@x"',
    );
    expectError(
      { codeOwners: [{ pattern: "a", owners: ["@x"] }, { pattern: "b", owners: ["alice"] }] },
      '.pr-triage.json: codeOwners[1].owners[0] "alice" must be @user, @org/team, or an email address',
    );
  });

  it("allows the same pattern in separate routes", () => {
    const config = parse({
      codeOwners: [
        { pattern: "src/**", owners: ["@a"] },
        { pattern: "src/**", owners: ["@b"] },
      ],
    });
    expect(config.codeOwners).toHaveLength(2);
  });

  it("names the given source in errors", () => {
    expect(() => parseTriageConfig('{"failPolicy":1}', "repo/.pr-triage.json")).toThrow(
      /^repo\/\.pr-triage\.json: failPolicy must be one of/,
    );
  });
});

describe("loadTriageConfig", () => {
  function memoryIo(files: Record<string, string>): ConfigLoaderIo & { reads: string[] } {
    const reads: string[] = [];
    return {
      reads,
      async readFile(path) {
        reads.push(path);
        return files[path] ?? null;
      },
    };
  }

  it("reads the config from the repository root", async () => {
    const path = join("/repo", CONFIG_FILE_NAME);
    const io = memoryIo({ [path]: '{"failPolicy":"never","ignore":["dist/**"]}' });
    const config = await loadTriageConfig("/repo", io);
    expect(io.reads).toEqual([path]);
    expect(config.failPolicy).toBe("never");
    expect(config.ignore).toEqual(["dist/**"]);
  });

  it("falls back to defaults when the file is missing", async () => {
    await expect(loadTriageConfig("/repo", memoryIo({}))).resolves.toEqual(defaultTriageConfig());
  });

  it("reports errors with the full config path", async () => {
    const path = join("/repo", CONFIG_FILE_NAME);
    await expect(loadTriageConfig("/repo", memoryIo({ [path]: "[]" }))).rejects.toThrow(
      `${path}: top-level value must be an object, got array`,
    );
  });

  it("uses the file system by default", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pr-triage-config-"));
    try {
      await expect(loadTriageConfig(dir)).resolves.toEqual(defaultTriageConfig());
      await writeFile(join(dir, CONFIG_FILE_NAME), '{"knownFlakes":["flaky"]}');
      const config = await loadTriageConfig(dir);
      expect(config.knownFlakes.map((re) => re.source)).toEqual(["flaky"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
