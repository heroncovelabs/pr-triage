// Deterministic parsers for compiler diagnostics in CI logs.
//
// parseGoBuildErrors understands `go build` / `go vet` output and
// parseRustcErrors understands `cargo check` / `rustc` output (both the default
// human-readable rendering and `--message-format=short`). Diagnostics are
// returned in the order they appear in the log; malformed input never throws.

export type CompilerSeverity = "error" | "warning" | "note" | "help";

export interface CompilerDiagnostic {
  file: string | null;
  line: number | null;
  column: number | null;
  // Rust error code (`E0425`) or lint name (`unused_variables`); Go has none.
  code: string | null;
  severity: CompilerSeverity;
  message: string;
}

const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

function splitLogLines(logText: string): string[] {
  return logText.replace(ANSI_OSC, "").replace(ANSI_CSI, "").replace(/\r\n?/g, "\n").split("\n");
}

function normalizePath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/");
}

// `./main.go:12:5: msg`, `main.go:12: msg` or `vet: ./main.go:12:5: msg`.
const GO_DIAGNOSTIC = /^(?:vet: )?((?:[A-Za-z]:)?[^\s:][^:]*?\.go):(\d+)(?::(\d+))?: (.+)$/;
// Tab-indented lines continue the previous diagnostic (e.g. `have`/`want`).
const GO_CONTINUATION = /^\t+(\S.*)$/;

export function parseGoBuildErrors(logText: string): CompilerDiagnostic[] {
  const diagnostics: CompilerDiagnostic[] = [];
  let current: CompilerDiagnostic | null = null;
  for (const line of splitLogLines(logText)) {
    const match = GO_DIAGNOSTIC.exec(line);
    if (match) {
      current = {
        file: normalizePath(match[1]),
        line: Number(match[2]),
        column: match[3] === undefined ? null : Number(match[3]),
        code: null,
        severity: "error",
        message: match[4].trim(),
      };
      diagnostics.push(current);
      continue;
    }
    const continuation = current ? GO_CONTINUATION.exec(line) : null;
    if (current && continuation) {
      current.message += "\n" + continuation[1].trimEnd();
      continue;
    }
    current = null;
  }
  return diagnostics;
}

// `error[E0425]: msg`, `warning: msg`, `error: msg`.
const RUST_HEADER = /^(error|warning|note|help)(?:\[([^\]\s]+)\])?: (.+)$/;
// ` --> src/main.rs:2:13` (primary span of the current diagnostic).
const RUST_LOCATION = /^\s*--> (.+?):(\d+):(\d+)\s*$/;
// `src/main.rs:2:13: error[E0425]: msg` from `--message-format=short`.
const RUST_SHORT = /^(.+?):(\d+):(\d+): (error|warning|note|help)(?:\[([^\]\s]+)\])?: (.+)$/;
// `= note: `#[warn(unused_variables)]` on by default` names the lint.
const RUST_LINT_NOTE = /^\s*= note: `#\[(?:warn|deny|forbid)\(([\w:]+)\)\]`/;

// Cargo/rustc summary lines that are not diagnostics in their own right.
const RUST_SUMMARY = [
  /^aborting due to /,
  /^could not compile `/,
  /^`[^`]+` \([^)]*\) generated \d+ warnings?/,
  /^build failed, waiting for other jobs to finish/,
];

export function parseRustcErrors(logText: string): CompilerDiagnostic[] {
  const diagnostics: CompilerDiagnostic[] = [];
  // Diagnostic currently being rendered; rustc separates diagnostics by blank lines.
  let current: CompilerDiagnostic | null = null;
  let hasLocation = false;
  for (const line of splitLogLines(logText)) {
    if (line.trim() === "") {
      current = null;
      continue;
    }

    const short = RUST_SHORT.exec(line);
    if (short) {
      current = null;
      if (RUST_SUMMARY.some((pattern) => pattern.test(short[6]))) continue;
      diagnostics.push({
        file: normalizePath(short[1]),
        line: Number(short[2]),
        column: Number(short[3]),
        code: short[5] ?? null,
        severity: short[4] as CompilerSeverity,
        message: short[6].trim(),
      });
      continue;
    }

    const header = RUST_HEADER.exec(line);
    if (header) {
      const severity = header[1] as CompilerSeverity;
      // A note/help directly attached to an open diagnostic is a child of it.
      if (current && (severity === "note" || severity === "help")) continue;
      current = null;
      if (RUST_SUMMARY.some((pattern) => pattern.test(header[3]))) continue;
      current = {
        file: null,
        line: null,
        column: null,
        code: header[2] ?? null,
        severity,
        message: header[3].trim(),
      };
      hasLocation = false;
      diagnostics.push(current);
      continue;
    }

    if (!current) continue;
    const location = RUST_LOCATION.exec(line);
    if (location) {
      if (!hasLocation) {
        current.file = normalizePath(location[1]);
        current.line = Number(location[2]);
        current.column = Number(location[3]);
        hasLocation = true;
      }
      continue;
    }
    const lint = current.code === null ? RUST_LINT_NOTE.exec(line) : null;
    if (lint) current.code = lint[1];
  }
  return diagnostics;
}
