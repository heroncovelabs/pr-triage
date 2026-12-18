// Command-line entry point: turns raw CI log text into a PR triage summary.
//
// runCli never calls process.exit; it resolves to the exit code instead so it
// can be driven from tests with an injected IO implementation.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classifyFailure } from "./classify.js";
import { correlateFailures } from "./correlate.js";
import type { CorrelatedFailure } from "./correlate.js";
import { parseCiLog } from "./parsers.js";
import type { ParsedFailure } from "./parsers.js";
import { renderTriageJson, renderTriageMarkdown } from "./render.js";
import type { TriageFinding, TriageReport } from "./render.js";

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  readFile(path: string): Promise<string>;
  readStdin(): Promise<string>;
}

export type OutputFormat = "markdown" | "json";

export interface CliOptions {
  format: OutputFormat;
  diffFiles: string[] | null;
  failOnFailures: boolean;
  help: boolean;
  logPath: string | null;
}

export const EXIT_OK = 0;
export const EXIT_FAILURES = 1;
export const EXIT_USAGE = 2;

export const USAGE = `Usage: pr-triage [options] [log-file]

Reads raw CI log text from log-file (or stdin when omitted or "-") and prints
a triage summary of the failures it contains.

Options:
  --format <markdown|json>  Output format (default: markdown)
  --diff-files <paths>      Comma-separated changed file paths to correlate
                            failures against (may be repeated)
  --fail-on-failures        Exit with code 1 when any failure is found
  -h, --help                Show this help and exit

Exit codes:
  0  success
  1  failures found and --fail-on-failures was given
  2  usage or input error
`;

class UsageError extends Error {}

function splitPaths(value: string): string[] {
  return value
    .split(",")
    .map((path) => path.trim())
    .filter((path) => path !== "");
}

function parseFormat(value: string): OutputFormat {
  if (value === "markdown" || value === "json") return value;
  throw new UsageError(`Invalid --format value: ${value} (expected markdown or json)`);
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    format: "markdown",
    diffFiles: null,
    failOnFailures: false,
    help: false,
    logPath: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inlineValue = eq === -1 ? null : arg.slice(eq + 1);

    const takeValue = (): string => {
      if (inlineValue !== null) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined) throw new UsageError(`Missing value for ${name}`);
      i++;
      return next;
    };

    switch (name) {
      case "-h":
      case "--help":
        options.help = true;
        break;
      case "--format":
        options.format = parseFormat(takeValue());
        break;
      case "--diff-files":
        options.diffFiles = [...(options.diffFiles ?? []), ...splitPaths(takeValue())];
        break;
      case "--fail-on-failures":
        if (inlineValue !== null) throw new UsageError(`${name} does not take a value`);
        options.failOnFailures = true;
        break;
      default:
        if (arg !== "-" && arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        if (options.logPath !== null) {
          throw new UsageError(`Unexpected extra argument: ${arg}`);
        }
        options.logPath = arg;
    }
  }
  return options;
}

function summarize(failure: ParsedFailure): string {
  const firstLine = failure.message.split("\n").find((line) => line.trim() !== "");
  return firstLine === undefined ? failure.testName : `${failure.testName}: ${firstLine.trim()}`;
}

// Builds one finding per parsed failure. When no runner-specific failure is
// found, a log-level finding is emitted if the classifier still recognises a
// failure signal (for example a dependency install error).
export function buildFindings(logText: string, diffFiles: readonly string[] | null): TriageFinding[] {
  const failures = parseCiLog(logText);
  const findings: TriageFinding[] = failures.map((failure, index) => {
    const classification = classifyFailure(`${failure.testName}\n${failure.message}`);
    const finding: TriageFinding = {
      id: `F${index + 1}`,
      category: classification.category,
      summary: summarize(failure),
      confidence: classification.confidence,
    };
    if (failure.filePath !== null) finding.file = failure.filePath;
    return finding;
  });

  if (findings.length === 0) {
    const classification = classifyFailure(logText);
    if (classification.matchedLines.length > 0) {
      findings.push({
        id: "F1",
        category: classification.category,
        summary: classification.matchedLines[0],
        confidence: classification.confidence,
      });
    }
  }

  if (diffFiles !== null) {
    const correlations = new Map<string, CorrelatedFailure>(
      correlateFailures(
        findings.map((finding) => ({ id: finding.id, file: finding.file, message: finding.summary })),
        diffFiles.map((path) => ({ path })),
      ).map((correlation) => [correlation.failureId, correlation]),
    );
    for (const finding of findings) {
      finding.relatedFiles = correlations.get(finding.id)?.matchedFiles ?? [];
    }
  }
  return findings;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const defaultIo: CliIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  readFile: (path) => readFile(path, "utf8"),
  readStdin,
};

export async function runCli(argv: readonly string[], io: CliIo = defaultIo): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    io.stderr(`error: ${errorMessage(error)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  if (options.help) {
    io.stdout(USAGE);
    return EXIT_OK;
  }

  let logText: string;
  try {
    logText =
      options.logPath === null || options.logPath === "-"
        ? await io.readStdin()
        : await io.readFile(options.logPath);
  } catch (error) {
    const source = options.logPath === null || options.logPath === "-" ? "stdin" : options.logPath;
    io.stderr(`error: could not read ${source}: ${errorMessage(error)}\n`);
    return EXIT_USAGE;
  }

  const report: TriageReport = { findings: buildFindings(logText, options.diffFiles) };
  io.stdout(options.format === "json" ? renderTriageJson(report) : renderTriageMarkdown(report));

  return options.failOnFailures && report.findings.length > 0 ? EXIT_FAILURES : EXIT_OK;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
