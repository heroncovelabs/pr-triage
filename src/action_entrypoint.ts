// GitHub Actions entrypoint: reads the CI failure log and changed-file list
// named by the action inputs, triages them, appends a `$GITHUB_STEP_SUMMARY`
// block, and reports the step's exit code with structured summary metadata.
//
// Zero runtime dependencies beyond Node built-ins. runActionEntrypoint never
// calls process.exit and takes its environment and file IO as arguments, so it
// can be driven deterministically from tests.

import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { FailureCategory } from "./classify.js";
import { EXIT_FAILURES, EXIT_OK, EXIT_USAGE } from "./cli.js";
import type { CorrelatedFailure } from "./correlate.js";
import type { GithubActionFailOn } from "./github_action.js";
import { renderMarkdownTable } from "./markdown_table.js";
import { runFullTriagePipeline } from "./pipeline.js";

export type ActionEnv = Readonly<Record<string, string | undefined>>;

export interface ActionEntrypointIo {
  readFile(path: string): Promise<string>;
  appendFile(path: string, text: string): Promise<void>;
}

export interface ActionInputs {
  logPath: string;
  changedFilesPath: string | null;
  failOn: GithubActionFailOn;
}

export interface ActionFailure {
  id: string;
  category: FailureCategory;
  confidence: number;
  file: string | null;
  testName: string | null;
  summary: string;
  relation: CorrelatedFailure["relation"];
  relatedFiles: string[];
  blocking: boolean;
}

export interface ActionSummaryMetadata {
  totalFailures: number;
  blockingFailures: number;
  relatedToChanges: number;
  changedFiles: number;
  categories: Record<FailureCategory, number>;
}

export interface ActionEntrypointResult {
  exitCode: number;
  stepSummary: string;
  failures: ActionFailure[];
  summary: ActionSummaryMetadata;
  /** Why triage could not run (bad input, unreadable file); null on success. */
  error: string | null;
}

const SUMMARY_TITLE = "## PR Triage";
const ALL_CLEAR = "✅ No failures found.";
const FAIL_ON_VALUES: readonly GithubActionFailOn[] = ["any", "error", "never"];

// Fixed order for the category breakdown, most actionable first.
const CATEGORY_ORDER: readonly FailureCategory[] = [
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
  "env_flake",
  "timeout",
];

// Failures caused by the change, matching the annotation and SARIF levels.
const ERROR_CATEGORIES: ReadonlySet<FailureCategory> = new Set([
  "code_regression",
  "type_or_lint",
  "dependency_or_lockfile",
]);

class InputError extends Error {}

/** Reads an action input the way @actions/core does: `INPUT_<NAME>`, trimmed. */
function getInput(env: ActionEnv, name: string): string {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

export function readActionInputs(env: ActionEnv): ActionInputs {
  const logPath = getInput(env, "log-path");
  if (logPath === "") throw new InputError("Input required and not supplied: log-path");

  const failOn = getInput(env, "fail-on") || "any";
  if (!(FAIL_ON_VALUES as readonly string[]).includes(failOn)) {
    throw new InputError(`Invalid fail-on value: ${failOn} (expected ${FAIL_ON_VALUES.join(", ")})`);
  }

  return {
    logPath,
    changedFilesPath: getInput(env, "changed-files-path") || null,
    failOn: failOn as GithubActionFailOn,
  };
}

function isBlocking(category: FailureCategory, failOn: GithubActionFailOn): boolean {
  if (failOn === "never") return false;
  return failOn === "any" || ERROR_CATEGORIES.has(category);
}

function emptyMetadata(): ActionSummaryMetadata {
  const categories = Object.fromEntries(CATEGORY_ORDER.map((category) => [category, 0]));
  return {
    totalFailures: 0,
    blockingFailures: 0,
    relatedToChanges: 0,
    changedFiles: 0,
    categories: categories as Record<FailureCategory, number>,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function formatLocation(failure: ActionFailure): string {
  return failure.file ?? "-";
}

function formatRelation(failure: ActionFailure): string {
  if (failure.relation === "unrelated") return "unrelated";
  return `${failure.relation.replace(/_/g, " ")}: ${failure.relatedFiles.join(", ")}`;
}

export function renderActionStepSummary(failures: readonly ActionFailure[], metadata: ActionSummaryMetadata): string {
  const lines: string[] = [SUMMARY_TITLE, ""];
  if (failures.length === 0) {
    lines.push(ALL_CLEAR);
    return lines.join("\n") + "\n";
  }

  let headline = `**${plural(metadata.totalFailures, "failure")}**, ${metadata.blockingFailures} blocking`;
  if (metadata.changedFiles > 0) {
    headline += `, ${metadata.relatedToChanges} related to ${plural(metadata.changedFiles, "changed file")}`;
  }
  lines.push(
    headline,
    "",
    renderMarkdownTable(
      ["Category", "Count"],
      CATEGORY_ORDER.filter((category) => metadata.categories[category] > 0).map((category) => [
        category,
        metadata.categories[category],
      ]),
      ["left", "right"],
    ),
    "",
    renderMarkdownTable(
      ["ID", "Category", "Location", "Summary", "Changed files", "Blocking"],
      failures.map((failure) => [
        failure.id,
        failure.category,
        formatLocation(failure),
        failure.summary,
        formatRelation(failure),
        failure.blocking ? "yes" : "no",
      ]),
    ),
  );
  return lines.join("\n") + "\n";
}

function renderErrorSummary(error: string): string {
  return [SUMMARY_TITLE, "", "❌ Triage could not run:", "", renderMarkdownTable(["Error"], [[error]]), ""].join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readInputFile(io: ActionEntrypointIo, path: string, label: string): Promise<string> {
  try {
    return await io.readFile(path);
  } catch (error) {
    throw new InputError(`Could not read ${label} ${path}: ${errorMessage(error)}`);
  }
}

function triage(
  logText: string,
  changedFilesText: string | undefined,
  failOn: GithubActionFailOn,
): { failures: ActionFailure[]; metadata: ActionSummaryMetadata } {
  const result = runFullTriagePipeline({ logText, diffText: changedFilesText });
  const correlationById = new Map(result.correlations.map((correlation) => [correlation.failureId, correlation]));

  const failures = result.findings.map((finding): ActionFailure => {
    const correlation = correlationById.get(finding.id);
    return {
      id: finding.id,
      category: finding.classification.category,
      confidence: finding.confidence,
      file: finding.failure.file,
      testName: finding.testName,
      summary: finding.summary,
      relation: correlation?.relation ?? "unrelated",
      relatedFiles: [...(correlation?.matchedFiles ?? [])],
      blocking: isBlocking(finding.classification.category, failOn),
    };
  });

  const metadata = emptyMetadata();
  metadata.totalFailures = failures.length;
  metadata.changedFiles = result.changedFiles.length;
  for (const failure of failures) {
    metadata.categories[failure.category] += 1;
    if (failure.blocking) metadata.blockingFailures += 1;
    if (failure.relation !== "unrelated") metadata.relatedToChanges += 1;
  }
  return { failures, metadata };
}

export const defaultActionIo: ActionEntrypointIo = {
  readFile: (path) => readFile(path, "utf8"),
  appendFile: (path, text) => appendFile(path, text, "utf8"),
};

export async function runActionEntrypoint(
  env: ActionEnv,
  io: ActionEntrypointIo = defaultActionIo,
): Promise<ActionEntrypointResult> {
  let result: ActionEntrypointResult;
  try {
    const inputs = readActionInputs(env);
    const logText = await readInputFile(io, inputs.logPath, "log file");
    const changedFilesText =
      inputs.changedFilesPath === null
        ? undefined
        : await readInputFile(io, inputs.changedFilesPath, "changed-files list");
    const { failures, metadata } = triage(logText, changedFilesText, inputs.failOn);
    result = {
      exitCode: metadata.blockingFailures > 0 ? EXIT_FAILURES : EXIT_OK,
      stepSummary: renderActionStepSummary(failures, metadata),
      failures,
      summary: metadata,
      error: null,
    };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    result = {
      exitCode: EXIT_USAGE,
      stepSummary: renderErrorSummary(error.message),
      failures: [],
      summary: emptyMetadata(),
      error: error.message,
    };
  }

  const stepSummaryPath = (env.GITHUB_STEP_SUMMARY ?? "").trim();
  if (stepSummaryPath !== "") {
    try {
      await io.appendFile(stepSummaryPath, result.stepSummary);
    } catch (error) {
      const message = `Could not write step summary ${stepSummaryPath}: ${errorMessage(error)}`;
      return { ...result, exitCode: EXIT_USAGE, error: result.error ?? message };
    }
  }
  return result;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  const result = await runActionEntrypoint(process.env);
  if (result.error !== null) process.stderr.write(`error: ${result.error}\n`);
  process.exitCode = result.exitCode;
}
