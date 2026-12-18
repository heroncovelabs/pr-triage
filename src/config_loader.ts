// Loading and strict validation of the `.pr-triage.json` repository config.
//
// The file is a JSON object; every key is optional:
//
//   {
//     "ignore": ["vendor/**", "docs/*.md"],
//     "knownFlakes": ["ECONNRESET", "timed out after \\d+ms"],
//     "failPolicy": "error",
//     "codeOwners": [{ "pattern": "src/parsers/**", "owners": ["@org/parsers"] }]
//   }
//
// Unknown keys and wrongly typed values are rejected with an error naming the
// source file and the JSON path of the offending value. Known flake patterns
// are compiled to RegExp at load time so invalid patterns fail early. A missing
// config file yields the defaults. This module has zero runtime dependencies.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GithubActionFailOn } from "./github_action.js";

export const CONFIG_FILE_NAME = ".pr-triage.json";

export interface CodeOwnerRoute {
  pattern: string;
  owners: string[];
}

export interface TriageConfig {
  ignore: string[];
  knownFlakes: RegExp[];
  failPolicy: GithubActionFailOn;
  codeOwners: CodeOwnerRoute[];
}

export interface ConfigLoaderIo {
  // Resolves to null when the file does not exist.
  readFile(path: string): Promise<string | null>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const TOP_LEVEL_KEYS = ["ignore", "knownFlakes", "failPolicy", "codeOwners"];
const ROUTE_KEYS = ["pattern", "owners"];
const FAIL_POLICIES: readonly GithubActionFailOn[] = ["any", "error", "never"];
// `@user`, `@org/team`, or an email address, as accepted by CODEOWNERS.
const OWNER_PATTERN = /^(?:@[A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?|[^\s@]+@[^\s@]+\.[^\s@]+)$/;

export function defaultTriageConfig(): TriageConfig {
  return { ignore: [], knownFlakes: [], failPolicy: "any", codeOwners: [] };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function rejectUnknownKeys(object: Record<string, unknown>, allowed: readonly string[], path: string, source: string): void {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      const where = path === "" ? "" : ` in ${path}`;
      throw new ConfigError(`${source}: unknown key "${key}"${where} (allowed: ${allowed.join(", ")})`);
    }
  }
}

function readArray(value: unknown, path: string, source: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ConfigError(`${source}: ${path} must be an array, got ${typeName(value)}`);
  }
  return value;
}

function readPattern(value: unknown, path: string, source: string): string {
  if (typeof value !== "string") {
    throw new ConfigError(`${source}: ${path} must be a string, got ${typeName(value)}`);
  }
  if (value.trim() === "") {
    throw new ConfigError(`${source}: ${path} must not be empty`);
  }
  if (value !== value.trim()) {
    throw new ConfigError(`${source}: ${path} must not have leading or trailing whitespace`);
  }
  return value;
}

function readStringList(value: unknown, path: string, source: string): string[] {
  const seen = new Set<string>();
  return readArray(value, path, source).map((item, index) => {
    const pattern = readPattern(item, `${path}[${index}]`, source);
    if (seen.has(pattern)) {
      throw new ConfigError(`${source}: ${path}[${index}] duplicates "${pattern}"`);
    }
    seen.add(pattern);
    return pattern;
  });
}

function readKnownFlakes(value: unknown, source: string): RegExp[] {
  return readStringList(value, "knownFlakes", source).map((pattern, index) => {
    try {
      return new RegExp(pattern);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConfigError(`${source}: knownFlakes[${index}] is not a valid regular expression: ${reason}`);
    }
  });
}

function readFailPolicy(value: unknown, source: string): GithubActionFailOn {
  const policy = FAIL_POLICIES.find((name) => name === value);
  if (policy === undefined) {
    const shown = typeof value === "string" ? `"${value}"` : typeName(value);
    throw new ConfigError(`${source}: failPolicy must be one of ${FAIL_POLICIES.map((p) => `"${p}"`).join(", ")}, got ${shown}`);
  }
  return policy;
}

function readRoute(value: unknown, path: string, source: string): CodeOwnerRoute {
  if (!isPlainObject(value)) {
    throw new ConfigError(`${source}: ${path} must be an object, got ${typeName(value)}`);
  }
  rejectUnknownKeys(value, ROUTE_KEYS, path, source);
  if (!("pattern" in value)) throw new ConfigError(`${source}: ${path}.pattern is required`);
  if (!("owners" in value)) throw new ConfigError(`${source}: ${path}.owners is required`);
  const pattern = readPattern(value.pattern, `${path}.pattern`, source);
  const owners = readStringList(value.owners, `${path}.owners`, source);
  if (owners.length === 0) {
    throw new ConfigError(`${source}: ${path}.owners must list at least one owner`);
  }
  owners.forEach((owner, index) => {
    if (!OWNER_PATTERN.test(owner)) {
      throw new ConfigError(`${source}: ${path}.owners[${index}] "${owner}" must be @user, @org/team, or an email address`);
    }
  });
  return { pattern, owners };
}

/** Parses and validates config text; throws ConfigError on any problem. */
export function parseTriageConfig(text: string, source: string = CONFIG_FILE_NAME): TriageConfig {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${source}: invalid JSON: ${reason}`);
  }
  if (!isPlainObject(data)) {
    throw new ConfigError(`${source}: top-level value must be an object, got ${typeName(data)}`);
  }
  rejectUnknownKeys(data, TOP_LEVEL_KEYS, "", source);

  const config = defaultTriageConfig();
  if (data.ignore !== undefined) config.ignore = readStringList(data.ignore, "ignore", source);
  if (data.knownFlakes !== undefined) config.knownFlakes = readKnownFlakes(data.knownFlakes, source);
  if (data.failPolicy !== undefined) config.failPolicy = readFailPolicy(data.failPolicy, source);
  if (data.codeOwners !== undefined) {
    config.codeOwners = readArray(data.codeOwners, "codeOwners", source).map((route, index) =>
      readRoute(route, `codeOwners[${index}]`, source),
    );
  }
  return config;
}

const defaultIo: ConfigLoaderIo = {
  async readFile(path) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
};

/** Loads `.pr-triage.json` from `repoRoot`, falling back to defaults when it is absent. */
export async function loadTriageConfig(repoRoot: string, io: ConfigLoaderIo = defaultIo): Promise<TriageConfig> {
  const path = join(repoRoot, CONFIG_FILE_NAME);
  const text = await io.readFile(path);
  return text === null ? defaultTriageConfig() : parseTriageConfig(text, path);
}
