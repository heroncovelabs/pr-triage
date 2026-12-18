// SARIF 2.1.0 exporter for triaged CI failure findings (`TriageReport`).
//
// Produces a log GitHub Code Scanning can ingest: one rule per failure
// ecosystem in a fixed order, one result per finding, and a stable partial
// fingerprint so the same finding is tracked across uploads. Output depends
// only on the findings, never on their input order or the host locale.
// Uses only Node built-ins; no third-party runtime dependencies.

import { createHash } from "node:crypto";
import { normalizeArtifactUri } from "./sarif.js";
import type { FailureEcosystem, FailureFinding, TriageReport } from "./types.js";

export interface SarifExportOptions {
  toolVersion?: string;
}

export type SarifExportLevel = "error" | "warning";

export interface SarifExportRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: SarifExportLevel };
}

export interface SarifExportLocation {
  physicalLocation: {
    artifactLocation: { uri: string };
    region?: { startLine: number };
  };
}

export interface SarifExportResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifExportLevel;
  message: { text: string };
  locations?: SarifExportLocation[];
  partialFingerprints: Record<string, string>;
}

export interface SarifExportLog {
  $schema: string;
  version: "2.1.0";
  runs: [
    {
      tool: {
        driver: {
          name: "pr-triage";
          version?: string;
          rules: SarifExportRule[];
        };
      };
      results: SarifExportResult[];
    },
  ];
}

const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const FINGERPRINT_KEY = "prTriageFinding/v1";
const DEFAULT_MESSAGE = "CI failure";

// Fixed order so every rule keeps the same ruleIndex across runs; "unknown" is last.
const RULES: readonly SarifExportRule[] = [
  rule("pytest", "PytestFailure", "A pytest test failed.", "error"),
  rule("vitest", "VitestFailure", "A Vitest test failed.", "error"),
  rule("jest", "JestFailure", "A Jest test failed.", "error"),
  rule("tsc", "TypeScriptError", "The TypeScript compiler reported an error.", "error"),
  rule("eslint", "EslintError", "ESLint reported an error.", "error"),
  rule("unknown", "UnknownFailure", "A CI step failed in an unrecognized tool.", "warning"),
];

function rule(
  ecosystem: FailureEcosystem,
  name: string,
  text: string,
  level: SarifExportLevel,
): SarifExportRule {
  return { id: `pr-triage/${ecosystem}`, name, shortDescription: { text }, defaultConfiguration: { level } };
}

// Plain code-unit comparison so ordering does not depend on the host locale.
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function ruleIndexFor(ecosystem: string | null | undefined): number {
  const index = RULES.findIndex((r) => r.id === `pr-triage/${ecosystem}`);
  return index === -1 ? RULES.length - 1 : index;
}

function normalizeLine(line: number | null | undefined): number | null {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : null;
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function messageText(finding: FailureFinding): string {
  const summary = trimmed(finding.summary);
  const testName = trimmed(finding.testName);
  const text = summary === "" ? DEFAULT_MESSAGE : summary;
  return testName === "" ? text : `${testName}: ${text}`;
}

// The line is left out so a finding keeps its fingerprint when code above it moves.
function fingerprint(ruleId: string, uri: string | null, text: string): string {
  return createHash("sha256")
    .update(JSON.stringify([ruleId, uri ?? "", text]))
    .digest("hex");
}

function toResult(finding: FailureFinding): SarifExportResult {
  const ruleIndex = ruleIndexFor(finding.ecosystem);
  const { id, defaultConfiguration } = RULES[ruleIndex];
  const text = messageText(finding);
  const uri = normalizeArtifactUri(finding.file);

  const result: SarifExportResult = {
    ruleId: id,
    ruleIndex,
    level: defaultConfiguration.level,
    message: { text },
    partialFingerprints: { [FINGERPRINT_KEY]: fingerprint(id, uri, text) },
  };
  if (uri !== null) {
    const location: SarifExportLocation = { physicalLocation: { artifactLocation: { uri } } };
    const startLine = normalizeLine(finding.line);
    if (startLine !== null) location.physicalLocation.region = { startLine };
    result.locations = [location];
  }
  return result;
}

function resultUri(result: SarifExportResult): string {
  return result.locations?.[0].physicalLocation.artifactLocation.uri ?? "";
}

function resultLine(result: SarifExportResult): number {
  return result.locations?.[0].physicalLocation.region?.startLine ?? 0;
}

function compareResults(a: SarifExportResult, b: SarifExportResult): number {
  return (
    a.ruleIndex - b.ruleIndex ||
    compareStrings(resultUri(a), resultUri(b)) ||
    resultLine(a) - resultLine(b) ||
    compareStrings(a.message.text, b.message.text)
  );
}

/** Converts a triage report (or its findings) into a deterministic SARIF 2.1.0 log. */
export function exportTriageSarif(
  input: TriageReport | readonly FailureFinding[],
  options: SarifExportOptions = {},
): SarifExportLog {
  const findings = Array.isArray(input) ? input : (input as TriageReport).findings;
  // Built key by key so the property order is fixed and an absent version is omitted.
  const driver: SarifExportLog["runs"][0]["tool"]["driver"] = {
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
    runs: [{ tool: { driver }, results: findings.map(toResult).sort(compareResults) }],
  };
}

/** Exports and serializes to pretty-printed JSON with a trailing newline. */
export function exportTriageSarifJson(
  input: TriageReport | readonly FailureFinding[],
  options: SarifExportOptions = {},
): string {
  return JSON.stringify(exportTriageSarif(input, options), null, 2) + "\n";
}
