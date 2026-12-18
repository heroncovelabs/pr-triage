import { describe, expect, it } from "vitest";
import { parseGoBuildErrors, parseRustcErrors } from "../src/compiler_parsers.js";

describe("parseGoBuildErrors", () => {
  it("extracts file, line, column and message from go build output", () => {
    const log = [
      "# example.com/app",
      "./main.go:12:5: undefined: foo",
      "./util/strings.go:3:8: \"os\" imported and not used",
    ].join("\n");
    expect(parseGoBuildErrors(log)).toEqual([
      { file: "./main.go", line: 12, column: 5, code: null, severity: "error", message: "undefined: foo" },
      {
        file: "./util/strings.go",
        line: 3,
        column: 8,
        code: null,
        severity: "error",
        message: "\"os\" imported and not used",
      },
    ]);
  });

  it("handles go vet output including the vet: prefix and missing columns", () => {
    const log = [
      "# example.com/app",
      "# [example.com/app]",
      "./main.go:10:2: fmt.Printf format %d has arg name of wrong type string",
      "vet: ./broken.go:4:1: expected declaration, found x",
      "legacy.go:7: possible misuse of unsafe.Pointer",
    ].join("\n");
    expect(parseGoBuildErrors(log)).toEqual([
      {
        file: "./main.go",
        line: 10,
        column: 2,
        code: null,
        severity: "error",
        message: "fmt.Printf format %d has arg name of wrong type string",
      },
      {
        file: "./broken.go",
        line: 4,
        column: 1,
        code: null,
        severity: "error",
        message: "expected declaration, found x",
      },
      {
        file: "legacy.go",
        line: 7,
        column: null,
        code: null,
        severity: "error",
        message: "possible misuse of unsafe.Pointer",
      },
    ]);
  });

  it("appends tab-indented continuation lines to the previous message", () => {
    const log = [
      "./a.go:9:9: not enough return values",
      "\thave ()",
      "\twant (int, error)",
      "./b.go:3:6: Foo redeclared in this block",
      "\t./c.go:5:6: other declaration of Foo",
      "too many errors",
      "\tstray indented line",
    ].join("\n");
    const diagnostics = parseGoBuildErrors(log);
    expect(diagnostics.map((d) => d.message)).toEqual([
      "not enough return values\nhave ()\nwant (int, error)",
      "Foo redeclared in this block\n./c.go:5:6: other declaration of Foo",
    ]);
    expect(diagnostics.map((d) => d.file)).toEqual(["./a.go", "./b.go"]);
  });

  it("strips ANSI codes, normalizes CRLF and Windows paths", () => {
    const log = "\u001b[31m.\\cmd\\main.go:1:2: syntax error\u001b[0m\r\nC:\\src\\x.go:3:4: undefined: y\r\n";
    expect(parseGoBuildErrors(log)).toEqual([
      { file: "./cmd/main.go", line: 1, column: 2, code: null, severity: "error", message: "syntax error" },
      { file: "C:/src/x.go", line: 3, column: 4, code: null, severity: "error", message: "undefined: y" },
    ]);
  });

  it("ignores indented test output, non-Go files and noise", () => {
    const log = [
      "--- FAIL: TestAdd (0.00s)",
      "    add_test.go:12: expected 3, got 4",
      "main.c:1:2: error: not go",
      "FAIL\texample.com/app [build failed]",
      "",
    ].join("\n");
    expect(parseGoBuildErrors(log)).toEqual([]);
    expect(parseGoBuildErrors("")).toEqual([]);
  });

  it("is deterministic across repeated calls", () => {
    const log = "./main.go:1:1: a\n./main.go:2:1: b\n";
    expect(parseGoBuildErrors(log)).toEqual(parseGoBuildErrors(log));
  });
});

const CARGO_LOG = `    Checking demo v0.1.0 (/work/demo)
error[E0425]: cannot find value \`x\` in this scope
 --> src/main.rs:2:20
  |
2 |     println!("{}", x);
  |                    ^ not found in this scope

warning: unused variable: \`y\`
 --> src/lib.rs:3:9
  |
3 |     let y = 1;
  |         ^ help: if this is intentional, prefix it with an underscore: \`_y\`
  |
  = note: \`#[warn(unused_variables)]\` on by default

error[E0308]: mismatched types
  --> src/util.rs:10:5
   |
9  | fn f() -> u32 {
   |           --- expected \`u32\` because of return type
10 |     "s"
   |     ^^^ expected \`u32\`, found \`&str\`
   |
note: function defined here
  --> src/other.rs:1:4
   |
1  | fn g() {}
   |    ^
help: try using a conversion method
   |
10 |     "s".parse().unwrap()
   |        ++++++++++++++++

Some errors have detailed explanations: E0308, E0425.
For more information about an error, try \`rustc --explain E0308\`.
warning: \`demo\` (lib) generated 1 warning
error: could not compile \`demo\` (lib) due to 2 previous errors; 1 warning emitted
`;

describe("parseRustcErrors", () => {
  it("extracts diagnostics from cargo check output", () => {
    expect(parseRustcErrors(CARGO_LOG)).toEqual([
      {
        file: "src/main.rs",
        line: 2,
        column: 20,
        code: "E0425",
        severity: "error",
        message: "cannot find value `x` in this scope",
      },
      {
        file: "src/lib.rs",
        line: 3,
        column: 9,
        code: "unused_variables",
        severity: "warning",
        message: "unused variable: `y`",
      },
      {
        file: "src/util.rs",
        line: 10,
        column: 5,
        code: "E0308",
        severity: "error",
        message: "mismatched types",
      },
    ]);
  });

  it("parses --message-format=short output", () => {
    const log = [
      "src/main.rs:2:20: error[E0425]: cannot find value `x` in this scope",
      "src/lib.rs:3:9: warning: unused variable: `y`",
      "error: aborting due to 1 previous error",
    ].join("\n");
    expect(parseRustcErrors(log)).toEqual([
      {
        file: "src/main.rs",
        line: 2,
        column: 20,
        code: "E0425",
        severity: "error",
        message: "cannot find value `x` in this scope",
      },
      {
        file: "src/lib.rs",
        line: 3,
        column: 9,
        code: null,
        severity: "warning",
        message: "unused variable: `y`",
      },
    ]);
  });

  it("keeps location-less errors and skips summary lines", () => {
    const log = [
      "error: linking with `cc` failed: exit status: 1",
      "  |",
      "  = note: ld: library not found",
      "",
      "error: aborting due to 1 previous error",
      "warning: build failed, waiting for other jobs to finish...",
    ].join("\n");
    expect(parseRustcErrors(log)).toEqual([
      {
        file: null,
        line: null,
        column: null,
        code: null,
        severity: "error",
        message: "linking with `cc` failed: exit status: 1",
      },
    ]);
  });

  it("reads clippy lint names from bracketed codes and lint-level notes", () => {
    const log = [
      "error: this comparison involving the minimum or maximum element is always true",
      " --> src/a.rs:4:8",
      "  |",
      "  = note: `#[deny(clippy::absurd_extreme_comparisons)]` on by default",
      "",
      "warning[clippy::needless_return]: unneeded `return` statement",
      " --> src/b.rs:2:5",
    ].join("\n");
    const diagnostics = parseRustcErrors(log);
    expect(diagnostics.map((d) => [d.file, d.code, d.severity])).toEqual([
      ["src/a.rs", "clippy::absurd_extreme_comparisons", "error"],
      ["src/b.rs", "clippy::needless_return", "warning"],
    ]);
  });

  it("emits standalone notes and normalizes ANSI, CRLF and Windows paths", () => {
    const log =
      "\u001b[1m\u001b[33mwarning\u001b[0m: unused import: `std::io`\r\n" +
      " --> src\\main.rs:1:5\r\n" +
      "\r\n" +
      "note: run with `RUST_BACKTRACE=1` for a backtrace\r\n";
    expect(parseRustcErrors(log)).toEqual([
      {
        file: "src/main.rs",
        line: 1,
        column: 5,
        code: null,
        severity: "warning",
        message: "unused import: `std::io`",
      },
      {
        file: null,
        line: null,
        column: null,
        code: null,
        severity: "note",
        message: "run with `RUST_BACKTRACE=1` for a backtrace",
      },
    ]);
  });

  it("returns nothing for empty or unrelated logs", () => {
    expect(parseRustcErrors("")).toEqual([]);
    expect(parseRustcErrors("   Compiling demo v0.1.0\n    Finished dev profile\n --> src/x.rs:1:1\n")).toEqual([]);
  });

  it("is deterministic across repeated calls", () => {
    expect(parseRustcErrors(CARGO_LOG)).toEqual(parseRustcErrors(CARGO_LOG));
  });
});
