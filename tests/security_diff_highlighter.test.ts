import { describe, expect, it } from "vitest";
import { scanDiffSecuritySignals } from "../src/security_diff_highlighter.js";

/** Builds a single-file git diff whose hunk adds `added` lines starting at `start`. */
function diffAdding(path: string, added: string[], start = 1): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},0 +${start},${added.length} @@`,
    ...added.map((line) => `+${line}`),
    "",
  ].join("\n");
}

function rulesFor(line: string): string[] {
  return scanDiffSecuritySignals(diffAdding("src/x.ts", [line])).map((s) => s.rule);
}

describe("scanDiffSecuritySignals", () => {
  it("reports file, line, column, snippet and remediation for added lines", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -10,3 +10,4 @@ function run() {",
      " const input = read();",
      "-const value = JSON.parse(input);",
      "+const value = eval(input);",
      "+log(value);",
      " return value;",
    ].join("\n");

    expect(scanDiffSecuritySignals(diff)).toEqual([
      {
        rule: "dynamic-code-eval",
        severity: "high",
        file: "src/app.ts",
        line: 11,
        column: 15,
        snippet: "const value = eval(input);",
        message: "Dynamic code evaluation via eval() or the Function constructor.",
        remediation:
          "Avoid evaluating strings as code; use JSON.parse for data or an explicit dispatch table for behaviour.",
      },
    ]);
  });

  it("detects eval and the Function constructor", () => {
    expect(rulesFor("eval(code);")).toEqual(["dynamic-code-eval"]);
    expect(rulesFor("const fn = new Function('a', body);")).toEqual(["dynamic-code-eval"]);
    expect(rulesFor("const fn = Function('return 1');")).toEqual(["dynamic-code-eval"]);
    expect(rulesFor("retrieval(x); myFunction(y); obj.eval(z);")).toEqual([]);
  });

  it("detects child_process shell execution", () => {
    expect(rulesFor("exec(`git log ${ref}`);")).toEqual(["shell-exec"]);
    expect(rulesFor("const out = execSync('ls ' + dir);")).toEqual(["shell-exec"]);
    expect(rulesFor("child_process.exec(cmd, cb);")).toEqual(["shell-exec"]);
    expect(rulesFor("spawn('ls', args, { shell: true });")).toEqual(["shell-exec"]);
    expect(rulesFor("const m = /a/.exec(text); spawn('ls', ['-l']);")).toEqual([]);
  });

  it("detects dangerouslySetInnerHTML", () => {
    expect(rulesFor("<div dangerouslySetInnerHTML={{ __html: html }} />")).toEqual(["dangerously-set-inner-html"]);
  });

  it("detects SQL built by interpolation or concatenation", () => {
    expect(rulesFor("db.query(`SELECT * FROM users WHERE id = ${id}`);")).toEqual(["sql-interpolation"]);
    expect(rulesFor("db.query(`DELETE FROM sessions WHERE token = '${t}'`);")).toEqual(["sql-interpolation"]);
    expect(rulesFor("db.query(`update users set name = ${n}`);")).toEqual(["sql-interpolation"]);
    expect(rulesFor('db.query("INSERT INTO logs VALUES (\'" + msg + "\')");')).toEqual(["sql-interpolation"]);
    expect(rulesFor("db.query('SELECT * FROM users WHERE id = ?', [id]);")).toEqual([]);
    expect(rulesFor("db.query(`SELECT * FROM users`);")).toEqual([]);
    expect(rulesFor("const msg = `Please update ${name} soon`;")).toEqual([]);
    expect(rulesFor('const msg = "Selected " + count;')).toEqual([]);
  });

  it("detects disabled TLS verification", () => {
    expect(rulesFor("https.request({ host, rejectUnauthorized: false });")).toEqual(["tls-verification-disabled"]);
    expect(rulesFor('process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";')).toEqual(["tls-verification-disabled"]);
    expect(rulesFor("request({ url, strictSSL: false });")).toEqual(["tls-verification-disabled"]);
    expect(rulesFor("requests.get(url, verify=False)")).toEqual(["tls-verification-disabled"]);
    expect(rulesFor("https.request({ host, rejectUnauthorized: true });")).toEqual([]);
  });

  it("detects wildcard CORS", () => {
    expect(rulesFor("res.setHeader('Access-Control-Allow-Origin', '*');")).toEqual(["wildcard-cors"]);
    expect(rulesFor('headers: { "access-control-allow-origin": "*" },')).toEqual(["wildcard-cors"]);
    expect(rulesFor("app.use(cors({ origin: '*' }));")).toEqual(["wildcard-cors"]);
    expect(rulesFor("app.use(cors());")).toEqual(["wildcard-cors"]);
    expect(rulesFor("app.use(cors({ origin: 'https://example.com' }));")).toEqual([]);
  });

  it("reports every rule matched on one line, ordered by column", () => {
    const signals = scanDiffSecuritySignals(diffAdding("src/x.ts", ["exec(eval(cmd), { shell: true });"]));
    expect(signals.map((s) => [s.rule, s.column])).toEqual([
      ["shell-exec", 1],
      ["dynamic-code-eval", 6],
    ]);
  });

  it("ignores context and removed lines", () => {
    const diff = [
      "--- a/src/x.ts",
      "+++ b/src/x.ts",
      "@@ -1,3 +1,2 @@",
      " eval(a);",
      "-exec(cmd);",
      " ok();",
    ].join("\n");
    expect(scanDiffSecuritySignals(diff)).toEqual([]);
  });

  it("skips comment-only and blank added lines", () => {
    const added = ["// never call eval(x)", "# verify=False is unsafe", " * dangerouslySetInnerHTML", "   ", "-- SELECT"];
    expect(scanDiffSecuritySignals(diffAdding("src/x.ts", added))).toEqual([]);
  });

  it("tracks line numbers across multiple hunks and files and sorts by file", () => {
    const diff = [
      "diff --git a/src/z.ts b/src/z.ts",
      "--- a/src/z.ts",
      "+++ b/src/z.ts",
      "@@ -1,2 +1,3 @@",
      " a();",
      "+eval(a);",
      " b();",
      "@@ -20,2 +21,3 @@",
      " c();",
      "-d();",
      "+exec(d);",
      "+e();",
      "diff --git a/src/a.ts b/src/a.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/a.ts",
      "@@ -0,0 +1,2 @@",
      "+ok();",
      "+el.innerHTML; x = { dangerouslySetInnerHTML: h };",
      "",
    ].join("\n");

    expect(scanDiffSecuritySignals(diff).map((s) => `${s.file}:${s.line} ${s.rule}`)).toEqual([
      "src/a.ts:2 dangerously-set-inner-html",
      "src/z.ts:2 dynamic-code-eval",
      "src/z.ts:22 shell-exec",
    ]);
  });

  it("handles CRLF, no-newline markers, timestamps and quoted paths", () => {
    const plain = [
      "--- old/app.js\t2026-01-01 00:00:00 +0000",
      "+++ new/app.js\t2026-01-02 00:00:00 +0000",
      "@@ -1 +1 @@",
      "-a",
      "\\ No newline at end of file",
      "+eval(a)",
      "\\ No newline at end of file",
      "",
    ].join("\r\n");
    expect(scanDiffSecuritySignals(plain).map((s) => [s.file, s.line, s.snippet])).toEqual([
      ["new/app.js", 1, "eval(a)"],
    ]);

    const quoted = [
      'diff --git "a/dir/say \\"hi\\".js" "b/dir/say \\"hi\\".js"',
      '--- "a/dir/say \\"hi\\".js"',
      '+++ "b/dir/say \\"hi\\".js"',
      "@@ -1 +1 @@",
      "-x",
      "+eval(x)",
    ].join("\n");
    expect(scanDiffSecuritySignals(quoted)[0].file).toBe('dir/say "hi".js');
  });

  it("treats added content that looks like a file marker as an added line", () => {
    const diff = ["--- a/q.sql", "+++ b/q.sql", "@@ -1 +1 @@", "-x", "+++ eval(y)"].join("\n");
    expect(scanDiffSecuritySignals(diff).map((s) => [s.file, s.line, s.snippet])).toEqual([
      ["q.sql", 1, "++ eval(y)"],
    ]);
  });

  it("ignores deleted files and lines outside of hunks without throwing", () => {
    const diff = [
      "commit abc",
      "+eval(not-in-a-hunk)",
      "diff --git a/gone.js b/gone.js",
      "deleted file mode 100644",
      "--- a/gone.js",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-eval(x)",
    ].join("\n");
    expect(scanDiffSecuritySignals(diff)).toEqual([]);
    expect(scanDiffSecuritySignals("")).toEqual([]);
    expect(scanDiffSecuritySignals("@@ -1 +1 @@\n+eval(x)")).toEqual([]);
  });

  it("recovers from hunks whose bodies end early", () => {
    const diff = [
      "--- a/one.js",
      "+++ b/one.js",
      "@@ -1,5 +1,5 @@",
      "+eval(a)",
      "diff --git a/two.js b/two.js",
      "--- a/two.js",
      "+++ b/two.js",
      "@@ -1 +1 @@",
      "-x",
      "+eval(b)",
    ].join("\n");
    expect(scanDiffSecuritySignals(diff).map((s) => `${s.file}:${s.line}`)).toEqual(["one.js:1", "two.js:1"]);
  });

  it("is deterministic and does not depend on file order", () => {
    const a = diffAdding("a.ts", ["eval(a)"]);
    const b = diffAdding("b.ts", ["app.use(cors())"]);
    expect(scanDiffSecuritySignals(b + a)).toEqual(scanDiffSecuritySignals(a + b));
    expect(scanDiffSecuritySignals(a + b)).toEqual(scanDiffSecuritySignals(a + b));
  });
});
