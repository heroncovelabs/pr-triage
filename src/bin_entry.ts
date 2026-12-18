// Unified command-line entry point: routes `pr-triage <command>` to the
// triage, action, SARIF, comment, and badge front ends.
//
// Zero runtime dependencies beyond Node built-ins. runBin never calls
// process.exit; it resolves to a deterministic exit code and takes its IO and
// environment as arguments so it can be driven from tests.

import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { runActionEntrypoint } from "./action_entrypoint.js";
import type { ActionEntrypointIo, ActionEnv } from "./action_entrypoint.js";
import { buildTriageShieldJson, renderTriageBadgeSvg } from "./badge.js";
import { buildFindings, defaultIo, EXIT_FAILURES, EXIT_OK, EXIT_USAGE, runCli } from "./cli.js";
import type { CliIo } from "./cli.js";
import { formatPrComment } from "./comment.js";
import type { TriageFinding } from "./render.js";
import { buildSarifLog, serializeSarifLog } from "./sarif.js";

export { EXIT_FAILURES, EXIT_OK, EXIT_USAGE };

export interface BinIo extends CliIo, ActionEntrypointIo {}

export type Command = "triage" | "action" | "sarif" | "comment" | "badge";

export const COMMANDS: readonly Command[] = ["triage", "action", "sarif", "comment", "badge"];

export const BIN_USAGE = `Usage: pr-triage <command> [options]

Commands:
  triage   Print a triage summary of a CI log (Markdown or JSON)
  action   Run the GitHub Actions entrypoint using INPUT_* environment inputs
  sarif    Export CI log failures as a SARIF 2.1.0 log
  comment  Render a sticky PR comment body for a CI log
  badge    Render a triage badge (SVG, or shields endpoint JSON)

Global options:
  --json      Emit machine-readable JSON output
  -h, --help  Show help (use "pr-triage <command> --help" for a command)

Exit codes:
  0  success
  1  failures found (triage/sarif/comment/badge with --fail-on-failures;
     action when blocking failures are found)
  2  usage or input error
`;

const LOG_OPTIONS = `Reads raw CI log text from log-file (or stdin when omitted or "-").

Options:
  --json              Emit JSON output
  --fail-on-failures  Exit with code 1 when any failure is found
  -h, --help          Show this help and exit
`;

export const COMMAND_USAGE: Readonly<Record<Exclude<Command, "triage">, string>> = {
  action: `Usage: pr-triage action [--json]

Runs the GitHub Actions entrypoint configured by INPUT_LOG-PATH,
INPUT_CHANGED-FILES-PATH, INPUT_FAIL-ON, and GITHUB_STEP_SUMMARY, and prints
the step summary (or the full result with --json).

Options:
  --json      Emit the full action result as JSON
  -h, --help  Show this help and exit
`,
  sarif: `Usage: pr-triage sarif [options] [log-file]

Prints a SARIF 2.1.0 log (always JSON; --json is accepted for uniformity).
${LOG_OPTIONS}`,
  comment: `Usage: pr-triage comment [options] [log-file]

Prints a sticky PR comment body (or {"body": ...} with --json).
${LOG_OPTIONS}`,
  badge: `Usage: pr-triage badge [options] [log-file]

Prints a triage badge SVG (or the shields endpoint JSON with --json).
${LOG_OPTIONS}`,
};

interface CommandOptions {
  json: boolean;
  help: boolean;
  failOnFailures: boolean;
  logPath: string | null;
}

// Bad input (for example an unreadable log file); exits with EXIT_USAGE.
class InputError extends Error {}

// Malformed arguments; additionally prints the command's usage.
class UsageError extends InputError {}

function isCommand(name: string): name is Command {
  return (COMMANDS as readonly string[]).includes(name);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseCommandArgs(argv: readonly string[]): CommandOptions {
  const options: CommandOptions = { json: false, help: false, failOnFailures: false, logPath: null };
  for (const arg of argv) {
    switch (arg) {
      case "-h":
      case "--help":
        options.help = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--fail-on-failures":
        options.failOnFailures = true;
        break;
      default:
        if (arg !== "-" && arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        if (options.logPath !== null) throw new UsageError(`Unexpected extra argument: ${arg}`);
        options.logPath = arg;
    }
  }
  return options;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

async function readLog(io: BinIo, logPath: string | null): Promise<string> {
  const fromStdin = logPath === null || logPath === "-";
  try {
    return fromStdin ? await io.readStdin() : await io.readFile(logPath);
  } catch (error) {
    throw new InputError(`could not read ${fromStdin ? "stdin" : logPath}: ${errorMessage(error)}`);
  }
}

// `--json` maps onto the triage CLI's `--format json`; everything else,
// including `--help`, is handled by runCli itself.
function runTriage(argv: readonly string[], io: BinIo): Promise<number> {
  const json = argv.includes("--json");
  const rest = argv.filter((arg) => arg !== "--json");
  return runCli(json ? [...rest, "--format", "json"] : rest, io);
}

async function runAction(options: CommandOptions, io: BinIo, env: ActionEnv): Promise<number> {
  if (options.failOnFailures) throw new UsageError("action does not accept --fail-on-failures (use INPUT_FAIL-ON)");
  if (options.logPath !== null) throw new UsageError(`Unexpected extra argument: ${options.logPath}`);

  const result = await runActionEntrypoint(env, io);
  if (result.error !== null) io.stderr(`error: ${result.error}\n`);
  io.stdout(options.json ? json(result) : result.stepSummary);
  return result.exitCode;
}

function renderLogCommand(command: "sarif" | "comment" | "badge", findings: TriageFinding[], asJson: boolean): string {
  switch (command) {
    case "sarif":
      return serializeSarifLog(
        buildSarifLog(
          findings.map((finding) => ({ category: finding.category, message: finding.summary, file: finding.file })),
        ),
      );
    case "comment": {
      const body = formatPrComment({ findings });
      return asJson ? json({ body }) : body;
    }
    case "badge": {
      const status = findings.length > 0 ? "failing" : "passing";
      return asJson
        ? json(buildTriageShieldJson(status, findings.length))
        : renderTriageBadgeSvg(status, findings.length) + "\n";
    }
  }
}

async function runCommand(command: Command, argv: readonly string[], io: BinIo, env: ActionEnv): Promise<number> {
  if (command === "triage") return runTriage(argv, io);

  const options = parseCommandArgs(argv);
  if (options.help) {
    io.stdout(COMMAND_USAGE[command]);
    return EXIT_OK;
  }
  if (command === "action") return runAction(options, io, env);

  const findings = buildFindings(await readLog(io, options.logPath), null);
  io.stdout(renderLogCommand(command, findings, options.json));
  return options.failOnFailures && findings.length > 0 ? EXIT_FAILURES : EXIT_OK;
}

export const defaultBinIo: BinIo = {
  ...defaultIo,
  appendFile: (path, text) => appendFile(path, text, "utf8"),
};

export async function runBin(
  argv: readonly string[],
  io: BinIo = defaultBinIo,
  env: ActionEnv = process.env,
): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) {
    io.stderr(`error: missing command\n\n${BIN_USAGE}`);
    return EXIT_USAGE;
  }
  if (command === "-h" || command === "--help" || command === "help") {
    io.stdout(BIN_USAGE);
    return EXIT_OK;
  }
  if (!isCommand(command)) {
    io.stderr(`error: unknown command: ${command}\n\n${BIN_USAGE}`);
    return EXIT_USAGE;
  }

  try {
    return await runCommand(command, rest, io, env);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    const usage = error instanceof UsageError && command !== "triage" ? `\n${COMMAND_USAGE[command]}` : "";
    io.stderr(`error: ${error.message}\n${usage}`);
    return EXIT_USAGE;
  }
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await runBin(process.argv.slice(2));
}
