// GitHub Marketplace `action.yml` manifest and copy-paste workflow quickstart
// for `heroncovelabs/pr-triage`.
//
// Zero runtime dependencies: the YAML is emitted by hand. Every string value
// is written as a JSON string literal, which is also a valid YAML
// double-quoted scalar, so no value can be misread as a number, boolean, or
// nested structure. Both renderers validate first and throw on any problem, so
// a manifest that renders is one GitHub will accept.

import type { GithubActionFailOn } from "./github_action.js";

export const ACTION_REPOSITORY = "heroncovelabs/pr-triage";

export interface ActionManifestInput {
  /** Input id; the runner exposes it as `INPUT_<ID>` (uppercased). */
  id: string;
  description: string;
  required: boolean;
  default?: string;
}

export interface ActionManifest {
  name: string;
  description: string;
  author: string;
  branding: { icon: string; color: string };
  inputs: readonly ActionManifestInput[];
  runs: { using: string; main: string };
}

export interface WorkflowQuickstartOptions {
  /** Git ref of the action to pin, e.g. `v1` or a commit SHA. */
  ref?: string;
  /** Shell command whose combined output is captured as the CI log. */
  testCommand?: string;
  logPath?: string;
  changedFilesPath?: string | null;
  failOn?: GithubActionFailOn;
}

/** Branding colors accepted by GitHub Actions metadata. */
export const BRANDING_COLORS: readonly string[] = [
  "white",
  "black",
  "yellow",
  "blue",
  "green",
  "orange",
  "red",
  "purple",
  "gray-dark",
];

/** JavaScript action runtimes currently supported by GitHub-hosted runners. */
export const NODE_RUNTIMES: readonly string[] = ["node20", "node24"];

const FAIL_ON_VALUES: readonly GithubActionFailOn[] = ["any", "error", "never"];

// Inputs must start with a letter or `_` and contain only alphanumerics, `-`, or `_`.
const INPUT_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;
// Feather icon names are lowercase kebab-case.
const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Refs and paths are interpolated into YAML and shell unquoted, so keep them to a safe set.
const SAFE_TOKEN = /^[A-Za-z0-9._/-]+$/;

export const DEFAULT_ACTION_MANIFEST: ActionManifest = {
  name: "PR Triage",
  description: "Deterministically triage CI failure logs into annotated, categorized findings for pull requests.",
  author: "heroncovelabs",
  branding: { icon: "filter", color: "orange" },
  inputs: [
    {
      id: "log-path",
      description: "Path to the CI failure log to triage.",
      required: true,
    },
    {
      id: "changed-files-path",
      description: "Optional path to a newline-separated list of files changed by the pull request.",
      required: false,
      default: "",
    },
    {
      id: "fail-on",
      description: "Which failures fail the step: any, error, or never.",
      required: false,
      default: "any",
    },
  ],
  runs: { using: "node20", main: "dist/index.js" },
};

function isSingleLine(value: string): boolean {
  return !/[\r\n]/.test(value);
}

function checkText(errors: string[], field: string, value: string): void {
  if (value.trim() === "") errors.push(`${field} must not be empty`);
  else if (!isSingleLine(value)) errors.push(`${field} must be a single line`);
}

/** Returns every problem with the manifest, in field order; empty when valid. */
export function validateActionManifest(manifest: ActionManifest): string[] {
  const errors: string[] = [];
  checkText(errors, "name", manifest.name);
  checkText(errors, "description", manifest.description);
  checkText(errors, "author", manifest.author);

  if (!ICON_NAME.test(manifest.branding.icon)) {
    errors.push(`branding.icon must be a Feather icon name, received ${JSON.stringify(manifest.branding.icon)}`);
  }
  if (!BRANDING_COLORS.includes(manifest.branding.color)) {
    errors.push(
      `branding.color must be one of ${BRANDING_COLORS.join(", ")}, received ${JSON.stringify(manifest.branding.color)}`,
    );
  }

  // The runner uppercases ids into env var names, so ids differing only in case collide.
  const seen = new Set<string>();
  manifest.inputs.forEach((input, index) => {
    const field = `inputs[${index}]`;
    if (!INPUT_ID.test(input.id)) {
      errors.push(`${field}.id is not a valid input id: ${JSON.stringify(input.id)}`);
    }
    const key = input.id.toUpperCase();
    if (seen.has(key)) errors.push(`${field}.id duplicates an earlier input: ${JSON.stringify(input.id)}`);
    seen.add(key);
    checkText(errors, `${field}.description`, input.description);
    if (input.default !== undefined && !isSingleLine(input.default)) {
      errors.push(`${field}.default must be a single line`);
    }
  });

  if (!NODE_RUNTIMES.includes(manifest.runs.using)) {
    errors.push(
      `runs.using must be one of ${NODE_RUNTIMES.join(", ")}, received ${JSON.stringify(manifest.runs.using)}`,
    );
  }
  const main = manifest.runs.main;
  if (!SAFE_TOKEN.test(main) || main.startsWith("/") || main.split("/").includes("..")) {
    errors.push(`runs.main must be a relative path, received ${JSON.stringify(manifest.runs.main)}`);
  }
  return errors;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function assertValid(errors: string[], what: string): void {
  if (errors.length > 0) throw new Error(`Invalid ${what}:\n- ${errors.join("\n- ")}`);
}

/** Renders `action.yml`; throws when the manifest fails validation. */
export function renderActionYaml(manifest: ActionManifest = DEFAULT_ACTION_MANIFEST): string {
  assertValid(validateActionManifest(manifest), "action manifest");
  const lines = [
    `name: ${quote(manifest.name)}`,
    `description: ${quote(manifest.description)}`,
    `author: ${quote(manifest.author)}`,
    "branding:",
    `  icon: ${quote(manifest.branding.icon)}`,
    `  color: ${quote(manifest.branding.color)}`,
  ];
  if (manifest.inputs.length > 0) {
    lines.push("inputs:");
    for (const input of manifest.inputs) {
      lines.push(`  ${input.id}:`);
      lines.push(`    description: ${quote(input.description)}`);
      lines.push(`    required: ${input.required}`);
      if (input.default !== undefined) lines.push(`    default: ${quote(input.default)}`);
    }
  }
  lines.push("runs:", `  using: ${quote(manifest.runs.using)}`, `  main: ${quote(manifest.runs.main)}`);
  return `${lines.join("\n")}\n`;
}

interface ResolvedQuickstartOptions {
  ref: string;
  testCommand: string;
  logPath: string;
  changedFilesPath: string | null;
  failOn: GithubActionFailOn;
}

function resolveQuickstartOptions(options: WorkflowQuickstartOptions): ResolvedQuickstartOptions {
  return {
    ref: options.ref ?? "v1",
    testCommand: options.testCommand ?? "npm test",
    logPath: options.logPath ?? "ci.log",
    changedFilesPath: options.changedFilesPath ?? null,
    failOn: options.failOn ?? "any",
  };
}

/** Returns every problem with the quickstart options; empty when valid. */
export function validateWorkflowQuickstartOptions(options: WorkflowQuickstartOptions = {}): string[] {
  const resolved = resolveQuickstartOptions(options);
  const errors: string[] = [];
  if (!SAFE_TOKEN.test(resolved.ref)) errors.push(`ref is not a valid git ref: ${quote(resolved.ref)}`);
  checkText(errors, "testCommand", resolved.testCommand);
  if (!SAFE_TOKEN.test(resolved.logPath)) errors.push(`logPath is not a safe path: ${quote(resolved.logPath)}`);
  if (resolved.changedFilesPath !== null && !SAFE_TOKEN.test(resolved.changedFilesPath)) {
    errors.push(`changedFilesPath is not a safe path: ${quote(resolved.changedFilesPath)}`);
  }
  if (!FAIL_ON_VALUES.includes(resolved.failOn)) {
    errors.push(`failOn must be one of ${FAIL_ON_VALUES.join(", ")}, received ${quote(String(resolved.failOn))}`);
  }
  return errors;
}

/**
 * Renders a `.github/workflows/pr-triage.yml` that runs the tests, captures
 * their output, and triages it only when they failed. The test step continues
 * on error so the triage step owns the job's final status.
 */
export function renderWorkflowQuickstart(options: WorkflowQuickstartOptions = {}): string {
  assertValid(validateWorkflowQuickstartOptions(options), "workflow quickstart options");
  const resolved = resolveQuickstartOptions(options);
  const lines = [
    "name: PR Triage",
    "on:",
    "  pull_request:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  triage:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - name: Run tests",
    "        id: tests",
    "        continue-on-error: true",
    "        run: |",
    // GitHub's default bash shell sets pipefail, so `tee` keeps the test exit status.
    `          ${resolved.testCommand} 2>&1 | tee ${resolved.logPath}`,
    "      - name: Triage failures",
    "        if: steps.tests.outcome == 'failure'",
    `        uses: ${ACTION_REPOSITORY}@${resolved.ref}`,
    "        with:",
    `          log-path: ${quote(resolved.logPath)}`,
  ];
  if (resolved.changedFilesPath !== null) {
    lines.push(`          changed-files-path: ${quote(resolved.changedFilesPath)}`);
  }
  lines.push(`          fail-on: ${quote(resolved.failOn)}`);
  return `${lines.join("\n")}\n`;
}
