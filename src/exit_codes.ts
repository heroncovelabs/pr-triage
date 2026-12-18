// Deterministic exit-status and signal classification.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies, no imports, and no mutable module state. It never reads the
// clock, the environment, or process state, treats its inputs as read-only,
// and freezes every lookup table. The same input always produces the same
// output.

export type ExitCodeCategory =
  | "success"
  | "failure"
  | "usage_error"
  | "internal_error"
  | "no_tests"
  | "timeout"
  | "docker_error"
  | "permission_denied"
  | "command_not_found"
  | "invalid_exit"
  | "oom"
  | "segfault"
  | "signal"
  | "unknown";

export type TriageCategory =
  | "code_regression"
  | "type_or_lint"
  | "dependency_or_lockfile"
  | "env_flake"
  | "timeout"
  | null;

/** Per-ecosystem reading of the status. */
export interface ExitCodeContexts {
  posix: string;
  linux: string;
  docker: string;
  pytest: string;
  npm: string;
}

export interface ExitCodeExplanation {
  /** The received status, preserved verbatim (may be NaN or out of range). */
  code: number;
  /** Alias of `code`, mirrored for callers that name the field differently. */
  exitCode: number;
  /** Canonical signal name such as "SIGKILL", or null when none applies. */
  signal: string | null;
  /** Signal number, or null when `signal` is null. */
  signalNumber: number | null;
  /** Origin of `signal`: explicit argument, derived from the code, or none. */
  signalSource: "argument" | "exit_code" | null;
  category: ExitCodeCategory;
  title: string;
  /** Alias of title. */
  label: string;
  summary: string;
  /** Alias of summary. */
  message: string;
  description: string;
  /** Alias of description. */
  details: string;
  likelyCauses: string[];
  recommendations: string[];
  retryable: boolean;
  isRetryable: boolean;
  isSuccess: boolean;
  isSignal: boolean;
  isTimeout: boolean;
  isOom: boolean;
  isSegfault: boolean;
  isCommandNotFound: boolean;
  isPermissionDenied: boolean;
  isUsageError: boolean;
  isDockerError: boolean;
  /** Alias of isSuccess. */
  ok: boolean;
  /** Alias of isSuccess. */
  success: boolean;
  /** True when the run did not succeed. */
  isFailure: boolean;
  /** True when the status was given an explicit mapping (not the fallback). */
  isKnown: boolean;
  tags: string[];
  contexts: ExitCodeContexts;
  posix: string;
  linux: string;
  docker: string;
  pytest: string;
  npm: string;
  triageCategory: TriageCategory;
}

/** Static description of one exact exit status. */
export interface ExitCodeSpec {
  category: ExitCodeCategory;
  title: string;
  summary: string;
  description: string;
  likelyCauses: readonly string[];
  recommendations: readonly string[];
  retryable: boolean;
  tags: readonly string[];
  contexts: ExitCodeContexts;
}

const LINUX_SIGNAL_NAMES: Readonly<Record<number, string>> = Object.freeze({
  1: "SIGHUP",
  2: "SIGINT",
  3: "SIGQUIT",
  4: "SIGILL",
  5: "SIGTRAP",
  6: "SIGABRT",
  7: "SIGBUS",
  8: "SIGFPE",
  9: "SIGKILL",
  10: "SIGUSR1",
  11: "SIGSEGV",
  12: "SIGUSR2",
  13: "SIGPIPE",
  14: "SIGALRM",
  15: "SIGTERM",
  16: "SIGSTKFLT",
  17: "SIGCHLD",
  18: "SIGCONT",
  19: "SIGSTOP",
  20: "SIGTSTP",
  21: "SIGTTIN",
  22: "SIGTTOU",
  23: "SIGURG",
  24: "SIGXCPU",
  25: "SIGXFSZ",
  26: "SIGVTALRM",
  27: "SIGPROF",
  28: "SIGWINCH",
  29: "SIGIO",
  30: "SIGPWR",
  31: "SIGSYS",
});

/** Reverse lookup from canonical signal name to its Linux number. */
const LINUX_SIGNAL_NUMBERS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(
    Object.entries(LINUX_SIGNAL_NAMES).map(([number, name]) => [
      name,
      Number(number),
    ]),
  ),
);

/** Human-readable titles for derived termination signals. */
const SIGNAL_TITLES: Readonly<Record<string, string>> = Object.freeze({
  SIGHUP: "Hangup (SIGHUP)",
  SIGINT: "Interrupted (SIGINT)",
  SIGQUIT: "Quit (SIGQUIT)",
  SIGILL: "Illegal instruction (SIGILL)",
  SIGTRAP: "Trapped (SIGTRAP)",
  SIGABRT: "Aborted (SIGABRT)",
  SIGBUS: "Bus error (SIGBUS)",
  SIGFPE: "Floating point exception (SIGFPE)",
  SIGKILL: "Killed (SIGKILL)",
  SIGUSR1: "Killed (SIGUSR1)",
  SIGSEGV: "Segmentation fault (SIGSEGV)",
  SIGUSR2: "Killed (SIGUSR2)",
  SIGPIPE: "Broken pipe (SIGPIPE)",
  SIGALRM: "Alarm clock (SIGALRM)",
  SIGTERM: "Terminated (SIGTERM)",
  SIGSTKFLT: "Stack fault (SIGSTKFLT)",
  SIGXCPU: "CPU time limit exceeded (SIGXCPU)",
  SIGXFSZ: "File size limit exceeded (SIGXFSZ)",
  SIGSYS: "Bad system call (SIGSYS)",
});

/** Per-category retryability. `isRetryable` always mirrors it. */
const RETRYABLE_BY_CATEGORY: Readonly<Record<ExitCodeCategory, boolean>> =
  Object.freeze({
    success: false,
    failure: false,
    usage_error: false,
    internal_error: true,
    no_tests: false,
    timeout: true,
    docker_error: true,
    permission_denied: false,
    command_not_found: false,
    invalid_exit: false,
    oom: false,
    segfault: false,
    signal: true,
    unknown: false,
  });

const TRIAGE_BY_CATEGORY: Readonly<Record<ExitCodeCategory, TriageCategory>> =
  Object.freeze({
    success: null,
    failure: "code_regression",
    usage_error: "code_regression",
    internal_error: "code_regression",
    no_tests: "code_regression",
    timeout: "timeout",
    docker_error: "env_flake",
    permission_denied: "env_flake",
    command_not_found: "env_flake",
    invalid_exit: "env_flake",
    oom: "env_flake",
    segfault: "env_flake",
    signal: "env_flake",
    unknown: "env_flake",
  });

/** Tags always attached to results of a given category. */
const CATEGORY_TAGS: Readonly<Record<ExitCodeCategory, readonly string[]>> =
  Object.freeze({
    success: [],
    failure: [],
    usage_error: ["usage_error"],
    internal_error: ["internal_error"],
    no_tests: ["no_tests", "no_tests_collected"],
    timeout: ["timeout", "timed_out"],
    docker_error: ["docker_error", "docker_daemon"],
    permission_denied: [
      "permission_denied",
      "cannot_execute",
      "not_executable",
    ],
    command_not_found: ["command_not_found", "not_found"],
    invalid_exit: ["invalid_exit"],
    oom: ["oom", "out_of_memory", "oom_killed", "memory"],
    segfault: ["segfault", "segmentation_fault", "memory"],
    signal: [],
    unknown: [],
  });

const ECOSYSTEM_TAGS: readonly string[] = Object.freeze([
  "posix",
  "linux",
  "docker",
  "pytest",
  "npm",
]);

/** BSD sysexits.h names keyed by exit status. */
export const SYSEXITS_TABLE: Readonly<
  Record<number, { readonly name: string; readonly meaning: string }>
> = Object.freeze({
  64: { name: "EX_USAGE", meaning: "command line usage error" },
  65: { name: "EX_DATAERR", meaning: "data format error" },
  66: { name: "EX_NOINPUT", meaning: "cannot open input" },
  67: { name: "EX_NOUSER", meaning: "addressee unknown" },
  68: { name: "EX_NOHOST", meaning: "host name unknown" },
  69: { name: "EX_UNAVAILABLE", meaning: "service unavailable" },
  70: { name: "EX_SOFTWARE", meaning: "internal software error" },
  71: { name: "EX_OSERR", meaning: "system error" },
  72: { name: "EX_OSFILE", meaning: "critical OS file missing" },
  73: { name: "EX_CANTCREAT", meaning: "cannot create output file" },
  74: { name: "EX_IOERR", meaning: "input/output error" },
  75: { name: "EX_TEMPFAIL", meaning: "temporary failure; user is invited to retry" },
  76: { name: "EX_PROTOCOL", meaning: "remote error in protocol" },
  77: { name: "EX_NOPERM", meaning: "permission denied" },
  78: { name: "EX_CONFIG", meaning: "configuration error" },
});

/** Category assigned to each sysexits status. */
const SYSEXITS_CATEGORY: Readonly<Record<number, ExitCodeCategory>> =
  Object.freeze({
    64: "usage_error",
    65: "failure",
    66: "failure",
    67: "failure",
    68: "failure",
    69: "failure",
    70: "internal_error",
    71: "failure",
    72: "failure",
    73: "failure",
    74: "failure",
    75: "failure",
    76: "failure",
    77: "permission_denied",
    78: "usage_error",
  });

function contexts(
  posix: string,
  linux: string,
  docker: string,
  pytest: string,
  npm: string,
): ExitCodeContexts {
  return Object.freeze({ posix, linux, docker, pytest, npm });
}

/** Category, retryability, and triage are derived, so entries omit them. */
interface ExitCodeSpecInput {
  category: ExitCodeCategory;
  title: string;
  summary: string;
  description: string;
  likelyCauses?: readonly string[];
  recommendations?: readonly string[];
  tags?: readonly string[];
  contexts: ExitCodeContexts;
}

function exitSpec(entry: ExitCodeSpecInput): ExitCodeSpec {
  return Object.freeze({
    category: entry.category,
    title: entry.title,
    summary: entry.summary,
    description: entry.description,
    likelyCauses: Object.freeze([...(entry.likelyCauses ?? [])]),
    recommendations: Object.freeze([...(entry.recommendations ?? [])]),
    retryable: RETRYABLE_BY_CATEGORY[entry.category],
    tags: Object.freeze([...(entry.tags ?? [])]),
    contexts: entry.contexts,
  });
}

function sysexitSpec(code: number): ExitCodeSpec {
  const entry = SYSEXITS_TABLE[code];
  const name = entry.name;
  const meaning = entry.meaning;
  const category = SYSEXITS_CATEGORY[code];
  const dataProblem = category === "failure" || category === "internal_error";
  return exitSpec({
    category,
    title: `${name} (${meaning}, exit code ${code})`,
    summary: `Status ${code} is BSD sysexits.h ${name}: ${meaning}.`,
    description:
      `Exit code ${code} follows BSD sysexits.h and reports ${name}: ${meaning}. ` +
      `No signal terminated the process; it exited deliberately with this status. ` +
      `Tools built on sysexits use the range 64..78 to distinguish usage, data, ` +
      `configuration, and I/O problems instead of a single generic failure.`,
    likelyCauses: dataProblem
      ? [
          `The command encountered ${meaning} while processing its input.`,
          "An upstream step produced malformed or missing data.",
          "A required system resource (user, host, file) was not available.",
        ]
      : [
          `The command was invoked in a way that violates ${name} (${meaning}).`,
          "A required configuration value is missing or invalid.",
        ],
    recommendations: dataProblem
      ? [
          `Inspect the command output for the specific ${meaning} and fix the failing input.`,
          "Re-run the command with the corrected input to confirm the fix.",
        ]
      : [
          "Check the command line and configuration against the tool's documented usage.",
          "Run the command's help flag to confirm required arguments.",
        ],
    tags: ["sysexits", name.toLowerCase(), name],
    contexts: contexts(
      `POSIX sysexits.h status ${code} (${name}): ${meaning}.`,
      `Linux process exited with status ${code} (${name}): ${meaning}; no signal involved.`,
      `Container exited with status ${code} (${name}): ${meaning}.`,
      `pytest normally uses 0..5; ${code} (${name}) does not come from pytest itself.`,
      `An npm script propagated status ${code} (${name}) from the command it ran.`,
    ),
  });
}

function signalSpec(
  code: number,
  signalName: string,
  signalNumber: number,
  fromArgument: boolean,
): ExitCodeSpec {
  const label = `${signalName} (${signalNumber})`;
  const title = SIGNAL_TITLES[signalName] ?? `Terminated by ${signalName}`;
  const delivery = fromArgument
    ? `The caller reported ${signalName} explicitly, so the process was terminated ` +
      `by signal ${signalNumber} rather than exiting cleanly.`
    : `Status ${code} equals 128 + ${signalNumber}, which conventionally means the ` +
      `shell observed ${label} terminating the process.`;
  return exitSpec({
    category: "signal",
    title,
    summary: `Terminated by ${label} (exit code ${code}).`,
    description:
      `${delivery} The process did not choose this status; the kernel or another ` +
      `process delivered the signal.`,
    likelyCauses: [
      `A ${signalName} signal was delivered to the process.`,
      "A supervising tool (CI runner, timeout wrapper, or user) stopped the process.",
      "A parent process tore down the job while it was still running.",
    ],
    recommendations: [
      "Check whether a timeout wrapper or cancellation ended the run.",
      "Re-run the job to determine whether the termination is reproducible.",
    ],
    tags: ["signal", signalName.toLowerCase(), "terminated"],
    contexts: contexts(
      `Wait status ${code} is reported by the shell as terminated by ${signalName}.`,
      `Linux shell convention: ${code} = 128 + ${signalNumber} (${signalName}).`,
      `Container exit code ${code} maps to ${signalName} inside the container.`,
      `pytest exited through signal ${signalName}; the run was interrupted.`,
      `The npm script was terminated by ${signalName}.`,
    ),
  });
}

function unknownSpec(
  original: number,
  explicitSignalName: string | null,
  explicitSignalNumber: number | null,
): ExitCodeSpec {
  const received = describeReceived(original);
  const valid = isValidStatus(original);
  const extra: readonly string[] = valid
    ? original === 255
      ? ["fatal_status"]
      : []
    : ["invalid_status"];
  const signalText =
    explicitSignalName !== null && explicitSignalNumber !== null
      ? ` An explicit signal ${explicitSignalName} (${explicitSignalNumber}) was reported alongside it.`
      : "";

  if (!valid) {
    return exitSpec({
      category: "unknown",
      title: `Invalid exit status ${received}`,
      summary: `The value ${received} cannot be a valid exit status, so the result is unknown.`,
      description:
        `The received value ${received} is not a valid exit status: exit statuses ` +
        `are integers in the range 0..255, and ${received} is out of range or ` +
        `not an integer. The original value is preserved as code ${received}.` +
        signalText,
      likelyCauses: [
        `The command failed with the received status ${received}.`,
        "A wrapper reported a non-integer, negative, or oversized status.",
        "Output was misparsed while extracting the exit status.",
      ],
      recommendations: [
        "Treat the run as failed and inspect the captured output for the real error.",
        "Extract the exit status as an integer in the range 0..255.",
      ],
      tags: ["unknown", ...extra],
      contexts: contexts(
        `POSIX status ${received} is not a valid exit status; valid statuses are 0..255, so the run failed with an unparseable status.`,
        `Linux status ${received} is outside the valid 0..255 range.`,
        `Container reported status ${received}, which is outside 0..255.`,
        `pytest reported status ${received}, which is outside its documented 0..5 range.`,
        `npm script reported status ${received}, which is outside 0..255.`,
      ),
    });
  }

  const hint =
    original === 255
      ? " Status 255 is often used for fatal errors or when an exit status could not be determined."
      : "";
  return exitSpec({
    category: "unknown",
    title: `Unknown exit status ${received}`,
    summary: `The command failed with unrecognized exit status ${received}.`,
    description:
      `The command failed with non-zero status ${received}, which has no specific ` +
      `meaning in this classifier.${hint}${signalText} The received value ` +
      `${received} is a valid exit status, so treat the run as failed and read its output.`,
    likelyCauses: [
      "The process reported an unclassified non-zero status.",
      "A tool-specific failure convention that is not mapped here.",
    ],
    recommendations: [
      "Read the captured output to identify the actual failure.",
      "Normalize the program's exit status to a documented value.",
    ],
    tags: ["unknown", ...extra],
    contexts: contexts(
      `POSIX status ${received} is non-zero, so the process failed; its exact meaning is unknown.`,
      `Linux status ${received} is non-zero with no known mapping.`,
      `Container exited with status ${received}; the meaning is unknown.`,
      `pytest does not document exit code ${received}.`,
      `npm script exited with undocumented status ${received}.`,
    ),
  });
}

function exitCodeTable(): Readonly<Record<number, ExitCodeSpec>> {
  const table: Record<number, ExitCodeSpec> = {
    0: exitSpec({
      category: "success",
      title: "Success",
      summary: "The command completed successfully.",
      description: "Exit code 0 means the process finished without error and no signal was involved.",
      tags: [],
      contexts: contexts(
        "POSIX exit status 0: success.",
        "Linux exit status 0: success.",
        "Container exited with status 0: success.",
        "pytest exit code 0: all collected tests passed.",
        "npm exit code 0: the script completed successfully.",
      ),
    }),
    1: exitSpec({
      category: "failure",
      title: "Failure",
      summary: "The command failed with a generic error.",
      description: "Exit code 1 is the catch-all failure status: the process ran to completion but reported an error.",
      likelyCauses: [
        "A test or assertion failed.",
        "The program hit an unhandled error condition.",
        "A script used `exit 1` to signal failure.",
      ],
      recommendations: [
        "Read the captured output for the first error line.",
        "Reproduce the command locally to see the detailed failure.",
      ],
      tags: ["failure", "test_failure", "generic_error"],
      contexts: contexts(
        "POSIX exit status 1: general error.",
        "Linux exit status 1: general error.",
        "Container exited with status 1: application error.",
        "pytest exit code 1: tests failed (some collected tests did not pass).",
        "npm exit code 1: generic failure; the script command failed.",
      ),
    }),
    2: exitSpec({
      category: "usage_error",
      title: "Usage error",
      summary: "The command was invoked incorrectly.",
      description:
        "Exit code 2 usually means a shell builtin was used incorrectly or the program " +
        "rejected its arguments; pytest uses it for a usage error.",
      likelyCauses: [
        "Missing or unknown command-line option.",
        "A shell builtin was misused.",
        "Required arguments were omitted.",
      ],
      recommendations: [
        "Check the command line against the tool's documented usage.",
        "Verify flags and their values are spelled correctly.",
      ],
      tags: ["usage_error", "bad_arguments"],
      contexts: contexts(
        "POSIX: shell builtins exit 2 on misuse.",
        "Linux exit status 2: usage or shell builtin misuse.",
        "Container exited with status 2: command invoked incorrectly.",
        "pytest exit code 2: test execution was interrupted by the user or a usage error.",
        "npm exit code 2: usage error in the invoked command.",
      ),
    }),
    3: exitSpec({
      category: "internal_error",
      title: "Internal error",
      summary: "The tool hit an internal error.",
      description: "Exit code 3 signals an error inside the tool itself rather than in the code under test.",
      likelyCauses: [
        "pytest encountered an internal error.",
        "The tool crashed while initializing.",
        "A plugin or extension raised unexpectedly.",
      ],
      recommendations: [
        "Re-run the command; internal errors are often transient.",
        "Check tool and plugin versions for known bugs.",
      ],
      tags: ["internal_error"],
      contexts: contexts(
        "POSIX exit status 3: tool-specific internal error.",
        "Linux exit status 3: tool-specific internal error.",
        "Container exited with status 3: tool internal error.",
        "pytest exit code 3: internal error while running tests.",
        "npm exit code 3: internal error reported by the invoked tool.",
      ),
    }),
    4: exitSpec({
      category: "usage_error",
      title: "Usage error (pytest)",
      summary: "The command-line invocation was rejected.",
      description: "Exit code 4 reports a command-line usage error, commonly from pytest rejecting its arguments.",
      likelyCauses: [
        "Unknown or conflicting command-line option.",
        "An invalid argument value was supplied.",
      ],
      recommendations: [
        "Run the command with `--help` to confirm supported options.",
        "Remove or correct the rejected argument.",
      ],
      tags: ["usage_error", "bad_arguments"],
      contexts: contexts(
        "POSIX exit status 4: tool-specific usage error.",
        "Linux exit status 4: tool-specific usage error.",
        "Container exited with status 4: usage error in the invoked tool.",
        "pytest exit code 4: command line usage error.",
        "npm exit code 4: usage error in the invoked command.",
      ),
    }),
    5: exitSpec({
      category: "no_tests",
      title: "No tests collected",
      summary: "No tests were collected or run.",
      description: "Exit code 5 means the test runner collected zero tests, so nothing was verified.",
      likelyCauses: [
        "The test selection or path filter matched nothing.",
        "Tests were skipped by configuration or markers.",
        "New test files were not discovered.",
      ],
      recommendations: [
        "Verify the test path and selection filters.",
        "Confirm the test files exist and follow the runner's naming convention.",
      ],
      tags: ["no_tests", "no_tests_collected"],
      contexts: contexts(
        "POSIX exit status 5: tool-specific 'nothing to do' result.",
        "Linux exit status 5: tool-specific 'nothing to do' result.",
        "Container exited with status 5: no tests executed.",
        "pytest exit code 5: no tests were collected.",
        "npm exit code 5 propagated from a test runner that collected no tests.",
      ),
    }),
    124: exitSpec({
      category: "timeout",
      title: "Timeout",
      summary: "The command exceeded its time limit.",
      description:
        "Exit code 124 is produced by GNU timeout when the wrapped command exceeded " +
        "its limit. timeout sends SIGTERM first and escalates to SIGKILL after " +
        "--kill-after, so the effective signal is only known if supplied explicitly.",
      likelyCauses: [
        "The command ran longer than the configured timeout.",
        "A dependency or network call stalled.",
      ],
      recommendations: [
        "Raise the timeout or speed up the slow step.",
        "Look for blocked I/O or network calls in the captured output.",
      ],
      tags: ["timeout", "timed_out", "time_exceeded"],
      contexts: contexts(
        "POSIX exit status 124: command timed out under GNU timeout.",
        "Linux exit status 124: GNU timeout terminated the wrapped command.",
        "Container exited with status 124: the wrapped command hit its timeout.",
        "pytest exit code 124: pytest was killed by a timeout wrapper.",
        "npm exit code 124: the script exceeded its time limit.",
      ),
    }),
    125: exitSpec({
      category: "docker_error",
      title: "Docker error",
      summary: "Docker itself failed to run the command.",
      description: "Exit code 125 from docker run means the Docker daemon or CLI failed before the container could run.",
      likelyCauses: [
        "The Docker daemon is unreachable.",
        "The image could not be pulled or the container could not be created.",
        "Invalid docker run arguments.",
      ],
      recommendations: [
        "Check the Docker daemon status and logs.",
        "Verify the image reference and docker run flags.",
      ],
      tags: ["docker_error", "docker_daemon"],
      contexts: contexts(
        "POSIX exit status 125: the wrapping tool failed before running the command.",
        "Linux exit status 125: docker run reported an error.",
        "Docker exit code 125: the container failed to start; the daemon or CLI reported an error.",
        "pytest exit code 125: pytest never started because its container failed.",
        "npm exit code 125: the command never ran because docker failed.",
      ),
    }),
    126: exitSpec({
      category: "permission_denied",
      title: "Permission denied (cannot execute)",
      summary: "The command was found but cannot execute.",
      description:
        "Exit code 126 means the command exists but cannot execute: permission denied, " +
        "not executable, or not a valid executable format.",
      likelyCauses: [
        "The file lacks execute permission.",
        "The file is a directory or has an invalid executable format.",
        "A mount is noexec.",
      ],
      recommendations: [
        "Grant execute permission (chmod +x) or fix ownership.",
        "Confirm the file is a valid executable for this platform.",
      ],
      tags: [
        "permission_denied",
        "permission",
        "cannot_execute",
        "not_executable",
      ],
      contexts: contexts(
        "POSIX exit status 126: command found but could not be executed.",
        "Linux exit status 126: permission denied when executing the command.",
        "Container exit code 126: the entrypoint exists but is not executable.",
        "pytest exit code 126: pytest could not be executed (not executable / permission denied).",
        "npm exit code 126: the script command could not be executed.",
      ),
    }),
    127: exitSpec({
      category: "command_not_found",
      title: "Command not found",
      summary: "The command does not exist.",
      description:
        "Exit code 127 means command not found: the shell could not locate the program. " +
        "Inside a container it usually means the executable is missing from the image.",
      likelyCauses: [
        "The binary is not installed or not on PATH.",
        "A typo in the command name.",
        "The executable is missing from the container image.",
      ],
      recommendations: [
        "Install the missing tool or fix the PATH.",
        "In Docker, ensure the executable exists in the image.",
      ],
      tags: ["command_not_found", "not_found", "command"],
      contexts: contexts(
        "POSIX exit status 127: command not found.",
        "Linux exit status 127: the shell reported command not found.",
        "Container exit code 127: the executable is missing from the image.",
        "pytest exit code 127: the pytest command itself was not found.",
        "npm exit code 127: the script command was not found.",
      ),
    }),
    128: exitSpec({
      category: "invalid_exit",
      title: "Invalid exit status",
      summary: "An invalid exit status was requested.",
      description:
        "Exit code 128 means `exit` was given an invalid argument; valid statuses are 0..255. " +
        "It is also the base of the 128+n signal convention, so interpret with care.",
      likelyCauses: [
        "A script called `exit` with a non-numeric or out-of-range argument.",
        "A status was double-converted into 128+n.",
      ],
      recommendations: [
        "Pass an integer 0..255 to `exit`.",
        "Check whether 128+n encoding was applied twice.",
      ],
      tags: ["invalid_exit", "bad_arguments"],
      contexts: contexts(
        "POSIX exit status 128: invalid argument to exit; valid statuses are 0..255.",
        "Linux exit status 128: invalid exit argument or the start of the signal range.",
        "Container exited with status 128: invalid exit argument inside the container.",
        "pytest exit code 128: an invalid exit status was produced.",
        "npm exit code 128: the invoked command produced an invalid exit status.",
      ),
    }),
    137: exitSpec({
      category: "oom",
      title: "Killed (SIGKILL / likely out of memory)",
      summary: "Killed by SIGKILL, usually an out-of-memory kill.",
      description:
        "Exit code 137 equals 128 + 9 (SIGKILL). In Docker and Kubernetes this usually " +
        "means the container exceeded its memory limit and was OOM-killed. SIGKILL " +
        "cannot be caught or ignored, so the process had no chance to clean up.",
      likelyCauses: [
        "The process exceeded its memory limit and the kernel OOM killer fired.",
        "The container was OOMKilled for exceeding its memory limit.",
        "An external supervisor or user sent SIGKILL.",
      ],
      recommendations: [
        "Reduce memory use or raise the container memory limit.",
        "Check for leaks or oversized inputs.",
      ],
      tags: [
        "oom",
        "OOM",
        "out_of_memory",
        "oom_killed",
        "OOMKilled",
        "memory",
        "memory_limit",
        "sigkill",
        "SIGKILL",
      ],
      contexts: contexts(
        "POSIX exit status 137: process killed by SIGKILL.",
        "Linux exit status 137: 128 + 9, process killed by SIGKILL; often the OOM killer.",
        "Container exit code 137: usually OOMKilled after exceeding the memory limit.",
        "pytest exit code 137: the test process was killed, usually for memory use.",
        "npm exit code 137: the Node process was killed, usually for memory use.",
      ),
    }),
    139: exitSpec({
      category: "segfault",
      title: "Segmentation fault (SIGSEGV)",
      summary: "The process crashed with a segmentation fault.",
      description:
        "Exit code 139 equals 128 + 11 (SIGSEGV): the process made an invalid native " +
        "memory access and was terminated by a segmentation fault.",
      likelyCauses: [
        "A native extension or binary dereferenced an invalid pointer.",
        "Stack overflow in native code.",
        "Memory corruption in a native dependency.",
      ],
      recommendations: [
        "Inspect the native dependencies and any compiled extensions.",
        "Enable core dumps or a debugger to locate the faulting frame.",
      ],
      tags: [
        "segfault",
        "segmentation_fault",
        "memory",
        "sigsegv",
        "SIGSEGV",
      ],
      contexts: contexts(
        "POSIX exit status 139: process terminated by SIGSEGV.",
        "Linux exit status 139: 128 + 11, segmentation fault (SIGSEGV).",
        "Container exit code 139: a segmentation fault inside the container.",
        "pytest exit code 139: pytest crashed with a segmentation fault in native code.",
        "npm exit code 139: the Node process crashed with a segmentation fault.",
      ),
    }),
  };
  for (const code of Object.keys(SYSEXITS_TABLE)) {
    table[Number(code)] = sysexitSpec(Number(code));
  }
  return Object.freeze(table);
}

/** Exact-status table for statuses with an explicit mapping. */
export const EXIT_CODE_TABLE: Readonly<Record<number, ExitCodeSpec>> =
  exitCodeTable();

/** Signal statuses covered by the 128+n convention. */
const MIN_SIGNAL_STATUS = 129;
const MAX_SIGNAL_STATUS = 192;

function isValidStatus(code: number): boolean {
  return Number.isInteger(code) && code >= 0 && code <= 255;
}

/** Maps a Linux signal number to its canonical name; null when out of range. */
export function signalNameFromNumber(signalNumber: number): string | null {
  if (!Number.isInteger(signalNumber)) return null;
  if (signalNumber >= 1 && signalNumber <= 31) {
    return LINUX_SIGNAL_NAMES[signalNumber] ?? "SIG" + String(signalNumber);
  }
  if (signalNumber === 32) return "SIGRTMIN-2";
  if (signalNumber === 33) return "SIGRTMIN-1";
  if (signalNumber >= 34 && signalNumber <= 64) {
    return `SIGRTMIN+${signalNumber - 34}`;
  }
  return null;
}

/** Maps a canonical signal name back to its Linux number; null when unknown. */
export function signalNumberFromName(signal: string): number | null {
  const known = LINUX_SIGNAL_NUMBERS[signal];
  if (known !== undefined) return known;
  if (signal === "SIGRTMIN-2") return 32;
  if (signal === "SIGRTMIN-1") return 33;
  const realtime = /^SIGRTMIN\+(\d{1,2})$/.exec(signal);
  if (realtime !== null) {
    const offset = Number(realtime[1]);
    if (offset <= 30) return 34 + offset;
  }
  return null;
}

/**
 * Normalizes a signal argument ("SIGKILL", "sigkill", "KILL", "kill", "9") to
 * the canonical "SIG..." name. Returns null for anything unrecognized.
 */
export function normalizeSignalName(signal: string): string | null {
  if (typeof signal !== "string") return null;
  const trimmed = signal.trim().toUpperCase();
  if (/^\d{1,3}$/.test(trimmed)) {
    return signalNameFromNumber(Number(trimmed));
  }
  const name = trimmed.startsWith("SIG") ? trimmed : `SIG${trimmed}`;
  return signalNumberFromName(name) === null ? null : name;
}

/** Derives the signal number implied by a 128+n status, if any. */
function signalNumberFromStatus(code: number): number | null {
  if (code >= MIN_SIGNAL_STATUS && code <= MAX_SIGNAL_STATUS) {
    return code - 128;
  }
  return null;
}

function describeReceived(code: number): string {
  if (Number.isNaN(code)) return "NaN";
  if (code === Number.POSITIVE_INFINITY) return "Infinity";
  if (code === Number.NEGATIVE_INFINITY) return "-Infinity";
  return String(code);
}

function tagCode(original: number): string {
  return `exit_code_${describeReceived(original)}`;
}

/** Labels the exit code with the category when no ecosystem tag already does. */
const CATEGORY_LABELS: Readonly<Partial<Record<ExitCodeCategory, string>>> =
  Object.freeze({
    success: "success",
    failure: "failure",
    internal_error: "internal_error",
    signal: "signal",
    unknown: "unknown",
  });

function buildExplanation(
  original: number,
  category: ExitCodeCategory,
  base: ExitCodeSpec,
  signalName: string | null,
  signalNumber: number | null,
  signalSource: "argument" | "exit_code" | null,
  extraTags: readonly string[],
  invalidSignalArg: boolean,
  isKnown: boolean,
): ExitCodeExplanation {
  const retryable = RETRYABLE_BY_CATEGORY[category];
  // Keep the mapped wording unless an explicit signal replaced an ordinary
  // mapping, in which case the signal itself explains the termination.
  const usesSignalText =
    signalName !== null &&
    signalNumber !== null &&
    base.category !== category;
  const derived =
    usesSignalText && signalName !== null && signalNumber !== null
      ? signalSpec(original, signalName, signalNumber, signalSource === "argument")
      : base;
  const ctx = derived.contexts;

  const tags: string[] = [category, tagCode(original)];
  const categoryLabel = CATEGORY_LABELS[category];
  if (categoryLabel !== undefined) tags.push(categoryLabel);
  tags.push(...CATEGORY_TAGS[category]);
  tags.push(...derived.tags);
  tags.push(...ECOSYSTEM_TAGS);
  if (signalName !== null) {
    tags.push("signal", signalName.toLowerCase());
  }
  tags.push(...extraTags);
  if (invalidSignalArg) {
    tags.push("invalid_signal");
  }

  // Each call returns fresh arrays so callers cannot affect later results.
  return {
    code: original,
    exitCode: original,
    signal: signalName,
    signalNumber,
    signalSource,
    category,
    title: derived.title,
    label: derived.title,
    summary: derived.summary,
    message: derived.summary,
    description: derived.description,
    details: derived.description,
    likelyCauses: [...derived.likelyCauses],
    recommendations: [...derived.recommendations],
    retryable,
    isRetryable: retryable,
    isSuccess: category === "success" && signalName === null,
    ok: category === "success" && signalName === null,
    success: category === "success" && signalName === null,
    isFailure: !(category === "success" && signalName === null),
    isSignal: signalName !== null,
    isTimeout: category === "timeout",
    isOom: category === "oom",
    isSegfault: category === "segfault",
    isCommandNotFound: category === "command_not_found",
    isPermissionDenied: category === "permission_denied",
    isUsageError: category === "usage_error",
    isDockerError: category === "docker_error",
    isKnown,
    tags,
    contexts: ctx,
    posix: ctx.posix,
    linux: ctx.linux,
    docker: ctx.docker,
    pytest: ctx.pytest,
    npm: ctx.npm,
    triageCategory: TRIAGE_BY_CATEGORY[category],
  };
}

/**
 * Classifies an exit status (optionally with a reported signal) into a
 * deterministic, fully populated explanation. Invalid input never throws.
 */
export function classifyExitCode(
  code: number,
  signal?: string,
): ExitCodeExplanation {
  const explicitName = signal === undefined ? null : normalizeSignalName(signal);
  // An invalid signal argument is ignored; only a 128+n status still yields one.
  const explicitNumber =
    explicitName === null ? null : signalNumberFromName(explicitName);
  const invalidSignalArg = signal !== undefined && explicitName === null;

  if (!isValidStatus(code)) {
    return buildExplanation(
      code,
      "unknown",
      unknownSpec(code, explicitName, explicitNumber),
      explicitName,
      explicitNumber,
      explicitName !== null ? "argument" : null,
      [],
      invalidSignalArg,
      false,
    );
  }

  // An invalid signal argument is ignored; only a 128+n status still yields one.
  const derivedNumber =
    explicitNumber === null ? signalNumberFromStatus(code) : null;
  const signalSource =
    explicitName !== null
      ? "argument"
      : derivedNumber !== null
        ? "exit_code"
        : null;
  const signalNumber = explicitNumber ?? derivedNumber;
  const signalName =
    explicitName ??
    (derivedNumber === null ? null : signalNameFromNumber(derivedNumber));

  const unknown = unknownSpec(code, null, null);
  const exactSpec = EXIT_CODE_TABLE[code];
  const base = exactSpec ?? unknown;
  // 128+n statuses are recognized even when the caller supplies the signal.
  const isKnown =
    exactSpec !== undefined || signalNumberFromStatus(code) !== null;
  let category: ExitCodeCategory = base.category;
  const extraTags: string[] = [];

  if (explicitName !== null) {
    // Special statuses keep their meaning; ordinary ones follow the signal.
    if (code === 137) {
      category = "oom";
      extraTags.push("killed");
    } else if (code === 139) {
      category = "segfault";
    } else if (code === 124) {
      category = "timeout";
    } else if (explicitName === "SIGSEGV") {
      category = "segfault";
    } else {
      category = "signal";
      if (explicitName === "SIGKILL") extraTags.push("killed");
    }
  } else if (derivedNumber !== null) {
    category = code === 137 ? "oom" : code === 139 ? "segfault" : "signal";
    if (code === 137) extraTags.push("killed");
  }

  return buildExplanation(
    code,
    category,
    base,
    signalName,
    signalNumber,
    signalSource,
    extraTags,
    invalidSignalArg,
    isKnown,
  );
}
