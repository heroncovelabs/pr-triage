// Deterministic SARIF 2.1.0 emitter for classified CI failures.
//
// Zero runtime dependencies: the same failures always produce the same SARIF
// log, regardless of input order. File paths are normalized to relative URIs;
// paths that are absolute, carry a scheme, or traverse upwards are dropped so a
// hostile log cannot point a code-scanning UI outside the repository.

import type { FailureCategory } from "./classify.js";

export interface SarifFailureRecord {
  category?: FailureCategory | string | null;
  message: string;
  file?: string | null;
  // Accepted as an alias of `file` so `ParsedFailure` records can be passed directly.
  filePath?: string | null;
  line?: number | null;
  testName?: string | null;
}

export interface BuildSarifOptions {
  toolVersion?: string;
}

export type SarifLevel = "error" | "warning";

export interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: SarifLevel };
}

export interface SarifLocation {
  physicalLocation: {
    artifactLocation: { uri: string };
    region?: { startLine: number };
  };
}

export interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifLevel;
  message: { text: string };
  locations?: SarifLocation[];
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: [
    {
      tool: {
        driver: {
          name: "pr-triage";
          version?: string;
          rules: SarifRule[];
        };
      };
      results: SarifResult[];
    },
  ];
}

const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const UNCLASSIFIED = "unclassified";
const DEFAULT_MESSAGE = "CI failure";

// Fixed order so every rule keeps the same ruleIndex across runs.
const RULES: readonly SarifRule[] = [
  rule("code_regression", "CodeRegression", "A test or assertion failed because of a code change.", "error"),
  rule("type_or_lint", "TypeOrLint", "A type check or lint step failed.", "error"),
  rule("dependency_or_lockfile", "DependencyOrLockfile", "Dependency installation or lockfile resolution failed.", "error"),
  rule("env_flake", "EnvFlake", "The CI environment or infrastructure failed.", "warning"),
  rule("timeout", "Timeout", "A test or CI step exceeded its time limit.", "warning"),
  rule(UNCLASSIFIED, "Unclassified", "The failure could not be classified.", "warning"),
];

function rule(id: string, name: string, text: string, level: SarifLevel): SarifRule {
  return { id, name, shortDescription: { text }, defaultConfiguration: { level } };
}

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function ruleIndexFor(category: string | null | undefined): number {
  const index = RULES.findIndex((r) => r.id === category);
  return index === -1 ? RULES.length - 1 : index;
}

/**
 * Normalizes a repository-relative path into a SARIF artifact URI, or returns
 * null when the path is empty, absolute, has a URI scheme or drive letter,
 * contains control characters, or traverses outside the root via `..`.
 */
export function normalizeArtifactUri(path: string | null | undefined): string | null {
  if (typeof path !== "string") return null;
  const trimmed = path.trim().replace(/\\/g, "/");
  if (trimmed === "" || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return null;

  const segments: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(encodeURIComponent(segment));
  }
  return segments.length > 0 ? segments.join("/") : null;
}

function normalizeLine(line: number | null | undefined): number | null {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : null;
}

function messageText(failure: SarifFailureRecord): string {
  const message = typeof failure.message === "string" ? failure.message.trim() : "";
  const testName = typeof failure.testName === "string" ? failure.testName.trim() : "";
  const text = message === "" ? DEFAULT_MESSAGE : message;
  return testName === "" ? text : `${testName}: ${text}`;
}

function toResult(failure: SarifFailureRecord): SarifResult {
  const ruleIndex = ruleIndexFor(failure.category);
  const { id, defaultConfiguration } = RULES[ruleIndex];
  const result: SarifResult = {
    ruleId: id,
    ruleIndex,
    level: defaultConfiguration.level,
    message: { text: messageText(failure) },
  };

  const uri = normalizeArtifactUri(failure.file ?? failure.filePath);
  if (uri !== null) {
    const location: SarifLocation = { physicalLocation: { artifactLocation: { uri } } };
    const startLine = normalizeLine(failure.line);
    if (startLine !== null) location.physicalLocation.region = { startLine };
    result.locations = [location];
  }
  return result;
}

function resultUri(result: SarifResult): string {
  return result.locations?.[0].physicalLocation.artifactLocation.uri ?? "";
}

function resultLine(result: SarifResult): number {
  return result.locations?.[0].physicalLocation.region?.startLine ?? 0;
}

function compareResults(a: SarifResult, b: SarifResult): number {
  return (
    a.ruleIndex - b.ruleIndex ||
    compareStrings(resultUri(a), resultUri(b)) ||
    resultLine(a) - resultLine(b) ||
    compareStrings(a.message.text, b.message.text)
  );
}

export function buildSarifLog(
  failures: readonly SarifFailureRecord[],
  options: BuildSarifOptions = {},
): SarifLog {
  // Built key by key so the property order is fixed and an absent version is omitted.
  const driver: SarifLog["runs"][0]["tool"]["driver"] = {
    name: "pr-triage",
    ...(options.toolVersion !== undefined ? { version: options.toolVersion } : {}),
    rules: RULES.map((r) => ({
      ...r,
      shortDescription: { ...r.shortDescription },
      defaultConfiguration: { ...r.defaultConfiguration },
    })),
  };

  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [{ tool: { driver }, results: failures.map(toResult).sort(compareResults) }],
  };
}

export function serializeSarifLog(log: SarifLog): string {
  return JSON.stringify(log, null, 2) + "\n";
}
