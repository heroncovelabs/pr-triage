import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CHANGED_FILES,
  DEFAULT_MAX_CHANGED_LINES,
  type ChecklistCheck,
  type ChecklistGateId,
  type PrChecklistInput,
  type PrChecklistReport,
  validatePrChecklist,
} from "../src/pr_checklist_validator.js";

function checkOf(report: PrChecklistReport, id: ChecklistGateId): ChecklistCheck {
  const check = report.checks.find((candidate) => candidate.id === id);
  if (check === undefined) throw new Error(`missing check ${id}`);
  return check;
}

const READY_PR: PrChecklistInput = {
  title: "Add retry budget",
  body: "Closes #42",
  files: [
    { path: "src/budget.ts", status: "modified", addedLines: ["export const retries = 3;"], deletions: 1 },
    { path: "tests/budget.test.ts", status: "modified", addedLines: ["it('works', () => {});"] },
  ],
};

describe("validatePrChecklist", () => {
  it("passes every gate for a ready PR, in a stable gate order", () => {
    const report = validatePrChecklist(READY_PR);
    expect(report.status).toBe("pass");
    expect(report.ready).toBe(true);
    expect(report.checks.map((check) => check.id)).toEqual([
      "linked-issue",
      "tests-added",
      "lockfile-updated",
      "no-todo-markers",
      "size-cap",
    ]);
    expect(report.checks.every((check) => check.status === "pass" && check.details.length === 0)).toBe(true);
    expect(report.summary).toBe("PR checklist passed: 5 check(s) green.");
  });

  it("is deterministic and does not mutate its input", () => {
    const snapshot = JSON.stringify(READY_PR);
    expect(validatePrChecklist(READY_PR)).toEqual(validatePrChecklist(READY_PR));
    expect(JSON.stringify(READY_PR)).toBe(snapshot);
  });

  describe("linked issue", () => {
    it.each([
      ["Fixes #7", ""],
      ["", "See acme/widgets#12 for context"],
      ["", "(#99)"],
      ["", "https://github.com/acme/widgets/issues/3"],
      ["#5 start of title", ""],
    ])("accepts title %j / body %j", (title, body) => {
      const report = validatePrChecklist({ ...READY_PR, title, body });
      expect(checkOf(report, "linked-issue").status).toBe("pass");
    });

    it.each([["No issue here", "Just a change"], ["Item#3 glued", "color: #fff"], ["", ""]])(
      "rejects title %j / body %j",
      (title, body) => {
        const check = checkOf(validatePrChecklist({ ...READY_PR, title, body }), "linked-issue");
        expect(check.status).toBe("fail");
        expect(check.details).toEqual(["title/body"]);
      },
    );

    it("handles a missing title and body", () => {
      const report = validatePrChecklist({ files: READY_PR.files });
      expect(checkOf(report, "linked-issue").status).toBe("fail");
    });

    it("supports a custom issue pattern, including stateful global regexes", () => {
      const options = { issuePattern: /\bPROJ-\d+\b/g };
      const input = { ...READY_PR, body: "Implements PROJ-12" };
      expect(checkOf(validatePrChecklist(input, options), "linked-issue").status).toBe("pass");
      expect(checkOf(validatePrChecklist(input, options), "linked-issue").status).toBe("pass");
      expect(checkOf(validatePrChecklist(READY_PR, options), "linked-issue").status).toBe("fail");
    });
  });

  describe("tests added", () => {
    it("fails when source changes lack test changes and lists them sorted", () => {
      const report = validatePrChecklist({
        ...READY_PR,
        files: [
          { path: "src/z.ts", addedLines: ["z"] },
          { path: "src/a.ts", addedLines: ["a"] },
          { path: "README.md", addedLines: ["docs"] },
        ],
      });
      const check = checkOf(report, "tests-added");
      expect(check.status).toBe("fail");
      expect(check.details).toEqual(["src/a.ts", "src/z.ts"]);
      expect(report.ready).toBe(false);
    });

    it("passes when no source file changed", () => {
      const check = checkOf(
        validatePrChecklist({ ...READY_PR, files: [{ path: "docs/guide.md", addedLines: ["hi"] }] }),
        "tests-added",
      );
      expect(check).toMatchObject({ status: "pass", message: "No source changes require tests." });
    });

    it("ignores deleted source files and deleted tests", () => {
      const onlyDeletion = validatePrChecklist({
        ...READY_PR,
        files: [{ path: "src/old.ts", status: "deleted", deletions: 10 }],
      });
      expect(checkOf(onlyDeletion, "tests-added").status).toBe("pass");

      const deletedTest = validatePrChecklist({
        ...READY_PR,
        files: [
          { path: "src/new.ts", status: "added", addedLines: ["x"] },
          { path: "tests/new.test.ts", status: "deleted", deletions: 5 },
        ],
      });
      expect(checkOf(deletedTest, "tests-added").status).toBe("fail");
    });

    it("treats test files inside the source tree as tests", () => {
      const report = validatePrChecklist({
        ...READY_PR,
        files: [
          { path: "src/a.ts", addedLines: ["a"] },
          { path: "src/a.test.ts", addedLines: ["t"] },
        ],
      });
      expect(checkOf(report, "tests-added").status).toBe("pass");
    });

    it("honours custom source directories and test predicates", () => {
      const input = { ...READY_PR, files: [{ path: "lib/core.py", addedLines: ["x = 1"] }] };
      expect(checkOf(validatePrChecklist(input), "tests-added").status).toBe("pass");
      expect(checkOf(validatePrChecklist(input, { sourceDirs: ["lib/"] }), "tests-added").status).toBe("fail");

      const withSpec = { ...READY_PR, files: [...input.files, { path: "lib/core_spec.py", addedLines: ["ok"] }] };
      const options = { sourceDirs: ["lib/"], isTestFile: (path: string) => path.endsWith("_spec.py") };
      expect(checkOf(validatePrChecklist(withSpec, options), "tests-added").status).toBe("pass");
    });
  });

  describe("lockfile updated", () => {
    it("fails when a manifest changes without its lockfile", () => {
      const check = checkOf(
        validatePrChecklist({ ...READY_PR, files: [...READY_PR.files, { path: "package.json", addedLines: ["x"] }] }),
        "lockfile-updated",
      );
      expect(check.status).toBe("fail");
      expect(check.details).toEqual(["package.json"]);
    });

    it.each([
      ["package.json", "package-lock.json"],
      ["package.json", "pnpm-lock.yaml"],
      ["Cargo.toml", "Cargo.lock"],
      ["go.mod", "go.sum"],
      ["pyproject.toml", "poetry.lock"],
    ])("passes when %s changes together with %s", (manifest, lockfile) => {
      const files = [...READY_PR.files, { path: manifest, addedLines: ["x"] }, { path: lockfile, additions: 3 }];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }), "lockfile-updated").status).toBe("pass");
    });

    it("accepts a lockfile in an ancestor directory but not in a sibling", () => {
      const rootLock = [
        { path: "packages/app/package.json", addedLines: ["x"] },
        { path: "package-lock.json", additions: 4 },
      ];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files: rootLock }), "lockfile-updated").status).toBe("pass");

      const siblingLock = [
        { path: "packages/app/package.json", addedLines: ["x"] },
        { path: "packages/lib/package-lock.json", additions: 4 },
      ];
      const check = checkOf(validatePrChecklist({ ...READY_PR, files: siblingLock }), "lockfile-updated");
      expect(check.status).toBe("fail");
      expect(check.details).toEqual(["packages/app/package.json"]);
    });

    it("ignores deleted manifests and unrelated look-alike names", () => {
      const files = [
        { path: "old/package.json", status: "deleted" as const, deletions: 20 },
        { path: "docs/package.json.md", addedLines: ["doc"] },
        { path: "constructor", addedLines: ["proto key"] },
      ];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }), "lockfile-updated").status).toBe("pass");
    });

    it("supports a custom manifest-to-lockfile map", () => {
      const files = [{ path: "deps.edn", addedLines: ["x"] }];
      const options = { lockfiles: { "deps.edn": ["deps.lock"] } };
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }, options), "lockfile-updated").status).toBe("fail");
      const withLock = [...files, { path: "deps.lock", additions: 1 }];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files: withLock }, options), "lockfile-updated").status).toBe(
        "pass",
      );
    });
  });

  describe("TODO/FIXME markers", () => {
    it("reports every added line with a marker, sorted and de-duplicated", () => {
      const files = [
        { path: "src/b.ts", addedLines: ["  // FIXME: handle null", "const ok = 1;"] },
        { path: "src/a.ts", addedLines: ["// TODO later", "// TODO later"] },
        { path: "tests/a.test.ts", addedLines: ["it('x')"] },
      ];
      const check = checkOf(validatePrChecklist({ ...READY_PR, files }), "no-todo-markers");
      expect(check.status).toBe("fail");
      expect(check.details).toEqual(["src/a.ts: // TODO later", "src/b.ts: // FIXME: handle null"]);
    });

    it("matches whole, case-sensitive words only", () => {
      const files = [
        ...READY_PR.files,
        { path: "src/c.ts", addedLines: ["const TODOS = [];", "// todo lowercase", "fixmeLater();"] },
      ];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }), "no-todo-markers").status).toBe("pass");
    });

    it("supports custom markers, escaping regex metacharacters", () => {
      const files = [...READY_PR.files, { path: "src/d.ts", addedLines: ["// XXX(perf) slow", "// TODO keep"] }];
      const check = checkOf(
        validatePrChecklist({ ...READY_PR, files }, { markers: ["XXX(perf)"] }),
        "no-todo-markers",
      );
      expect(check.details).toEqual(["src/d.ts: // XXX(perf) slow"]);
    });

    it("passes when the marker list is empty", () => {
      const files = [...READY_PR.files, { path: "src/e.ts", addedLines: ["// TODO"] }];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }, { markers: [] }), "no-todo-markers").status).toBe(
        "pass",
      );
    });
  });

  describe("size cap", () => {
    it("passes exactly at the default caps", () => {
      const files = Array.from({ length: DEFAULT_MAX_CHANGED_FILES }, (_, index) => ({
        path: `docs/page${String(index).padStart(2, "0")}.md`,
        additions: index === 0 ? DEFAULT_MAX_CHANGED_LINES : 0,
      }));
      expect(checkOf(validatePrChecklist({ ...READY_PR, files }), "size-cap").status).toBe("pass");
    });

    it("fails when lines or files exceed the cap", () => {
      const tooManyLines = [{ path: "docs/a.md", additions: 300, deletions: 201 }];
      expect(checkOf(validatePrChecklist({ ...READY_PR, files: tooManyLines }), "size-cap").details).toEqual([
        "501 changed lines exceed the cap of 500",
      ]);

      const check = checkOf(
        validatePrChecklist(READY_PR, { maxChangedFiles: 1, maxChangedLines: 1 }),
        "size-cap",
      );
      expect(check.status).toBe("fail");
      expect(check.details).toEqual([
        "3 changed lines exceed the cap of 1",
        "2 changed files exceed the cap of 1",
      ]);
    });

    it("prefers explicit additions over the added line count", () => {
      const files = [{ path: "docs/a.md", additions: 10, addedLines: ["only one"] }];
      const check = checkOf(validatePrChecklist({ ...READY_PR, files }), "size-cap");
      expect(check.message).toBe("PR size (10 lines, 1 files) is within the cap.");
    });
  });

  describe("severity configuration", () => {
    const messy: PrChecklistInput = {
      title: "Big change",
      files: [{ path: "src/x.ts", addedLines: ["// TODO"] }],
    };

    it("aggregates failures into a not-ready report", () => {
      const report = validatePrChecklist(messy);
      expect(report.status).toBe("fail");
      expect(report.ready).toBe(false);
      expect(report.checks.map((check) => check.status)).toEqual(["fail", "fail", "pass", "fail", "pass"]);
      expect(report.summary).toBe("PR checklist failed: 3 failed, 0 warned of 5 check(s).");
    });

    it("downgrades gates to warnings while staying ready", () => {
      const report = validatePrChecklist(messy, {
        severity: { "linked-issue": "warn", "tests-added": "warn", "no-todo-markers": "warn" },
      });
      expect(report.status).toBe("warn");
      expect(report.ready).toBe(true);
      expect(report.summary).toBe("PR checklist passed with warnings: 0 failed, 3 warned of 5 check(s).");
    });

    it("omits gates that are switched off", () => {
      const report = validatePrChecklist(messy, {
        severity: { "linked-issue": "off", "tests-added": "off", "no-todo-markers": "warn", "size-cap": "off" },
      });
      expect(report.checks.map((check) => check.id)).toEqual(["lockfile-updated", "no-todo-markers"]);
      expect(report.status).toBe("warn");
    });

    it("handles an empty PR with every gate off", () => {
      const severity = {
        "linked-issue": "off",
        "tests-added": "off",
        "lockfile-updated": "off",
        "no-todo-markers": "off",
        "size-cap": "off",
      } as const;
      const report = validatePrChecklist({ files: [] }, { severity });
      expect(report).toEqual({
        status: "pass",
        ready: true,
        checks: [],
        summary: "PR checklist passed: 0 check(s) green.",
      });
    });
  });
});
