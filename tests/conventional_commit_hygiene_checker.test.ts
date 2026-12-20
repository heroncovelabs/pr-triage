import { describe, expect, it } from "vitest";
import {
  type CommitHygieneOptions,
  type CommitViolation,
  checkConventionalCommitHygiene,
  COMMIT_HYGIENE_RULE_IDS,
  DEFAULT_COMMIT_TYPES,
  DEFAULT_MAX_DESCRIPTION_LENGTH,
  DEFAULT_MAX_SUBJECT_LENGTH,
} from "../src/conventional_commit_hygiene_checker.js";

function checkOne(subject: string, options?: CommitHygieneOptions): CommitViolation[] {
  return checkConventionalCommitHygiene([subject], options);
}

function pairs(violations: readonly CommitViolation[]): Array<[string, string]> {
  return violations.map((violation) => [violation.rule, violation.offendingText]);
}

describe("checkConventionalCommitHygiene", () => {
  describe("well-formed subjects", () => {
    it("accepts every default type with a lowercase imperative description", () => {
      const subjects = DEFAULT_COMMIT_TYPES.map((type) => `${type}: do the thing`);
      expect(checkConventionalCommitHygiene(subjects)).toEqual([]);
    });

    it("accepts scopes, breaking markers, and common description shapes", () => {
      expect(
        checkConventionalCommitHygiene([
          "fix(parser): handle empty logs",
          "refactor(api)!: drop legacy endpoint",
          "feat!: switch config format",
          "fix(api/v2): handle retries",
          "docs(readme): explain flags",
          "feat: add CLI flag",
          "fix: handle API keys",
          "chore: bump deps (patch)",
          'test: cover "quoted" paths',
        ]),
      ).toEqual([]);
    });

    it("accepts uppercase after the first letter and does not flag full stops mid-description", () => {
      expect(
        checkConventionalCommitHygiene([
          "feat: add iOS support",
          "fix: escape .env loader",
          "feat: support v2.0 payloads",
        ]),
      ).toEqual([]);
    });

    it("returns no violations for an empty list or for clean subjects", () => {
      expect(checkConventionalCommitHygiene([])).toEqual([]);
      expect(checkConventionalCommitHygiene(["feat: add retry budget", "fix(parser): handle empty logs"])).toEqual([]);
    });
  });

  describe("subject-level rules", () => {
    it("reports empty subjects as commit-subject-empty and nothing else", () => {
      expect(pairs(checkOne(""))).toEqual([["commit-subject-empty", ""]]);
    });

    it("reports whitespace-only subjects once as commit-subject-empty", () => {
      expect(pairs(checkOne("   "))).toEqual([["commit-subject-empty", "   "]]);
      expect(pairs(checkOne("\t"))).toEqual([["commit-subject-empty", "\t"]]);
    });

    it("reports leading and trailing whitespace with the whitespace run as offending text", () => {
      expect(pairs(checkOne(" feat: add thing"))).toEqual([["commit-subject-whitespace", " "]]);
      expect(pairs(checkOne("feat: add thing "))).toEqual([["commit-subject-whitespace", " "]]);
      // Offending text is ordered ordinally: tab (0x09) sorts before space (0x20).
      expect(pairs(checkOne("  fix(api): handle thing\t"))).toEqual([
        ["commit-subject-whitespace", "\t"],
        ["commit-subject-whitespace", "  "],
      ]);
    });

    it("reports multi-line subjects once and still checks the first line", () => {
      expect(pairs(checkOne("feat: add thing\n\nlonger body\nwith two lines"))).toEqual([
        ["commit-subject-multiline", "feat: add thing\n\nlonger body\nwith two lines"],
      ]);
      expect(pairs(checkOne("feat: add thing\r\nbody"))).toEqual([
        ["commit-subject-multiline", "feat: add thing\r\nbody"],
      ]);
      expect(pairs(checkOne("feat: add thing\n"))).toEqual([
        ["commit-subject-multiline", "feat: add thing\n"],
      ]);
      expect(pairs(checkOne("Feat: add thing\nbody"))).toEqual([
        ["commit-subject-multiline", "Feat: add thing\nbody"],
        ["commit-type-format", "Feat"],
      ]);
    });

    it("reports subjects longer than the limit with the whole subject as offending text", () => {
      const long = `feat(api)!: ${"word ".repeat(13).trim()}`; // 76 characters, description inside its limit
      expect(long.length).toBeGreaterThan(DEFAULT_MAX_DESCRIPTION_LENGTH);
      expect(long.length).toBeLessThanOrEqual(DEFAULT_MAX_SUBJECT_LENGTH);
      expect(checkOne(long)).toEqual([]);
      const overSubject = `feat(api)!: ${"word ".repeat(20).trim()}`; // 111 characters
      expect(overSubject.length).toBeGreaterThan(DEFAULT_MAX_SUBJECT_LENGTH);
      expect(checkOne(overSubject)).toEqual([
        {
          subjectIndex: 0,
          rule: "commit-description-length",
          offendingText: overSubject.slice("feat(api)!: ".length),
          message: `Description is ${overSubject.length - "feat(api)!: ".length} characters; the limit is ${DEFAULT_MAX_DESCRIPTION_LENGTH}.`,
        },
        {
          subjectIndex: 0,
          rule: "commit-subject-length",
          offendingText: overSubject,
          message: `Subject is ${overSubject.length} characters; the limit is ${DEFAULT_MAX_SUBJECT_LENGTH}.`,
        },
      ]);
    });

    it("reports a long subject whose description fits, with the subject limit only", () => {
      // A long scope keeps the description short while the whole subject goes over the limit.
      const scope = "s".repeat(80);
      const subject = `feat(${scope}): add retry budget`;
      expect(subject.length).toBeGreaterThan(DEFAULT_MAX_SUBJECT_LENGTH);
      expect(checkOne(subject, { scopes: [scope] })).toEqual([
        {
          subjectIndex: 0,
          rule: "commit-subject-length",
          offendingText: subject,
          message: `Subject is ${subject.length} characters; the limit is ${DEFAULT_MAX_SUBJECT_LENGTH}.`,
        },
      ]);
    });

    it("honours a custom subject limit and accepts a subject exactly at the limit", () => {
      const subject = "feat: add retry budget";
      expect(checkOne(subject, { maxSubjectLength: subject.length })).toEqual([]);
      expect(checkOne(subject, { maxSubjectLength: subject.length - 1 })).toEqual([
        {
          subjectIndex: 0,
          rule: "commit-subject-length",
          offendingText: subject,
          message: `Subject is ${subject.length} characters; the limit is ${subject.length - 1}.`,
        },
      ]);
    });

    it("reports both size limits when one subject breaks both", () => {
      const description = `${"word ".repeat(20).trim()} ${"x".repeat(25)}`;
      const subject = `feat: ${description}`;
      expect(subject.length).toBeGreaterThan(DEFAULT_MAX_SUBJECT_LENGTH);
      expect(pairs(checkOne(subject))).toEqual([
        ["commit-description-length", description],
        ["commit-subject-length", subject],
      ]);
    });
  });

  describe("type rules", () => {
    it("reports a missing type when the colon has nothing before it", () => {
      expect(pairs(checkOne(": add thing"))).toEqual([["commit-type-missing", ":"]]);
      expect(pairs(checkOne(" : add thing"))).toEqual([
        ["commit-subject-whitespace", " "],
        ["commit-type-missing", ":"],
      ]);
      expect(pairs(checkOne("!:"))).toEqual([
        ["commit-description-missing", ""],
        ["commit-type-missing", "!"],
      ]);
    });

    it("reports a missing separator when there is no colon at all", () => {
      expect(pairs(checkOne("add retry budget"))).toEqual([
        ["commit-separator-missing", " retry budget"],
        ["commit-type-enum", "add"],
      ]);
      expect(pairs(checkOne("12345: add retry budget"))).toEqual([["commit-type-format", "12345"]]);
    });

    it("reports types that are not a single lowercase word of letters as commit-type-format", () => {
      expect(pairs(checkOne("Feat: add thing"))).toEqual([["commit-type-format", "Feat"]]);
      expect(pairs(checkOne("FEAT: add thing"))).toEqual([["commit-type-format", "FEAT"]]);
      expect(pairs(checkOne("feat2: add thing"))).toEqual([["commit-type-format", "feat2"]]);
      expect(pairs(checkOne("my type: add thing"))).toEqual([["commit-type-format", "my type"]]);
      expect(pairs(checkOne("feat/core: add thing"))).toEqual([["commit-type-format", "feat/core"]]);
      expect(pairs(checkOne("feat core: add thing"))).toEqual([["commit-type-format", "feat core"]]);
    });

    it("reports unknown lowercase types as commit-type-enum with the type as offending text", () => {
      expect(pairs(checkOne("feature: add thing"))).toEqual([["commit-type-enum", "feature"]]);
      expect(pairs(checkOne("hotfix: repair thing"))).toEqual([["commit-type-enum", "hotfix"]]);
      expect(pairs(checkOne("Fix: repair thing"))).toEqual([["commit-type-format", "Fix"]]);
    });

    it("honours a custom type list", () => {
      expect(checkOne("feature: add thing", { types: ["feature"] })).toEqual([]);
      expect(pairs(checkOne("feat: add thing", { types: ["feature"] }))).toEqual([["commit-type-enum", "feat"]]);
      expect(pairs(checkOne("FEAT: add thing", { types: ["feature"] }))).toEqual([["commit-type-format", "FEAT"]]);
    });
  });

  describe("scope rules", () => {
    it("reports empty scope parentheses and keeps checking the rest of the header", () => {
      expect(pairs(checkOne("fix(): typo"))).toEqual([["commit-scope-empty", ""]]);
      expect(pairs(checkOne("fix( ): typo"))).toEqual([["commit-scope-empty", " "]]);
      expect(pairs(checkOne("fix()!: typo"))).toEqual([["commit-scope-empty", ""]]);
      expect(pairs(checkOne("fix(): typo."))).toEqual([
        ["commit-description-punctuation", "."],
        ["commit-scope-empty", ""],
      ]);
    });

    it("reports uppercase, spaced, or unclosed scopes as commit-scope-format", () => {
      expect(pairs(checkOne("fix(Core): typo"))).toEqual([["commit-scope-format", "Core"]]);
      expect(pairs(checkOne("fix(my scope): typo"))).toEqual([["commit-scope-format", "my scope"]]);
      expect(pairs(checkOne("fix(-api): typo"))).toEqual([["commit-scope-format", "-api"]]);
      expect(pairs(checkOne("fix(core: typo"))).toEqual([["commit-scope-format", "(core"]]);
    });

    it("accepts dotted, dashed, underscored, and slashed scopes", () => {
      expect(
        checkConventionalCommitHygiene([
          "fix(api): typo",
          "fix(api/v2): typo",
          "fix(api-v2): typo",
          "fix(api_v2): typo",
          "fix(api.v2): typo",
          "fix(api)!: typo",
        ]),
      ).toEqual([]);
    });

    it("reports scopes outside the configured list as commit-scope-enum", () => {
      expect(pairs(checkOne("fix(web): typo", { scopes: ["api", "cli"] }))).toEqual([["commit-scope-enum", "web"]]);
      expect(checkOne("fix(api): typo", { scopes: ["api", "cli"] })).toEqual([]);
      expect(checkOne("fix: typo", { scopes: ["api"] })).toEqual([]);
      expect(pairs(checkOne("fix(api): typo", { scopes: [] }))).toEqual([["commit-scope-enum", "api"]]);
    });

    it("reports text after the closing parenthesis as commit-scope-format", () => {
      expect(pairs(checkOne("fix(api) extra: typo"))).toEqual([["commit-scope-format", " extra"]]);
      expect(pairs(checkOne("fix(api)extra!: typo"))).toEqual([["commit-scope-format", "extra!"]]);
      expect(pairs(checkOne("fix(api)!nope: thing"))).toEqual([["commit-scope-format", "!nope"]]);
      expect(pairs(checkOne("fix(api) !: x"))).toEqual([["commit-scope-format", " !"]]);
      expect(pairs(checkOne("fix(api)\t!: x"))).toEqual([["commit-scope-format", "\t!"]]);
      expect(pairs(checkOne("feat(a)!!: x"))).toEqual([["commit-scope-format", "!!"]]);
      expect(pairs(checkOne("feat(a)(b): x"))).toEqual([["commit-scope-format", "(b)"]]);
      expect(pairs(checkOne("feat(!): x"))).toEqual([["commit-scope-format", "!"]]);
    });

    it("reports whitespace between the type and the scope as commit-type-format", () => {
      expect(pairs(checkOne("fix (api): x"))).toEqual([["commit-type-format", "fix "]]);
      expect(pairs(checkOne("fix\t(api): x"))).toEqual([["commit-type-format", "fix\t"]]);
    });

    it("reports a missing type when the scope starts the header", () => {
      expect(pairs(checkOne("(!): x"))).toEqual([["commit-type-missing", "("]]);
      expect(pairs(checkOne("feat): x"))).toEqual([["commit-type-format", "feat)"]]);
    });
  });

  describe("separator rules", () => {
    it("reports a missing colon separator and points at the text after the type or scope", () => {
      expect(pairs(checkOne("feat add thing"))).toEqual([["commit-separator-missing", " add thing"]]);
      expect(pairs(checkOne("feat(api) add thing"))).toEqual([["commit-separator-missing", " add thing"]]);
      expect(pairs(checkOne("feat!"))).toEqual([["commit-separator-missing", "feat!"]]);
      expect(pairs(checkOne("feat(api)!"))).toEqual([["commit-separator-missing", "feat(api)!"]]);
    });

    it("reports whitespace before the colon", () => {
      expect(pairs(checkOne("feat : add thing"))).toEqual([["commit-separator-whitespace", " :"]]);
      expect(pairs(checkOne("feat(api) : add thing"))).toEqual([["commit-separator-whitespace", " :"]]);
      expect(pairs(checkOne("feat\t: add thing"))).toEqual([["commit-separator-whitespace", "\t:"]]);
    });

    it("reports a missing space, extra spaces, or a tab after the colon", () => {
      expect(pairs(checkOne("feat:add thing"))).toEqual([["commit-separator-whitespace", "add thing"]]);
      expect(pairs(checkOne("feat:  add thing"))).toEqual([["commit-separator-whitespace", "  add thing"]]);
      expect(pairs(checkOne("feat:\tadd thing"))).toEqual([["commit-separator-whitespace", "\tadd thing"]]);
      expect(pairs(checkOne("fix(api):   handle logs"))).toEqual([["commit-separator-whitespace", "   handle logs"]]);
      expect(pairs(checkOne("feat:fix: thing"))).toEqual([["commit-separator-whitespace", "fix: thing"]]);
    });
  });

  describe("description rules", () => {
    it("reports a missing description", () => {
      expect(checkOne("feat:")).toEqual([
        {
          subjectIndex: 0,
          rule: "commit-description-missing",
          offendingText: "",
          message: "Description after the colon must not be empty.",
        },
      ]);
      expect(pairs(checkOne("feat(api)!:"))).toEqual([["commit-description-missing", ""]]);
    });

    it("reports a description that is only spaces as missing and as a separator problem", () => {
      // The trailing spaces are trimmed off the subject first, so only the missing description remains.
      expect(pairs(checkOne("feat:   "))).toEqual([
        ["commit-description-missing", ""],
        ["commit-subject-whitespace", "   "],
      ]);
      expect(pairs(checkOne("feat:\t"))).toEqual([
        ["commit-description-missing", ""],
        ["commit-subject-whitespace", "\t"],
      ]);
    });

    it("warns when the description starts with an uppercase letter", () => {
      expect(pairs(checkOne("feat: Add thing"))).toEqual([["commit-description-case", "A"]]);
      expect(pairs(checkOne("docs(readme): README updated"))).toEqual([["commit-description-case", "R"]]);
      expect(checkOne("feat: add thing")).toEqual([]);
    });

    it("reports a trailing full stop or ellipsis with the punctuation as offending text", () => {
      expect(pairs(checkOne("feat: add thing."))).toEqual([["commit-description-punctuation", "."]]);
      expect(pairs(checkOne("feat: add thing..."))).toEqual([["commit-description-punctuation", "..."]]);
      expect(pairs(checkOne("feat: add thing.."))).toEqual([["commit-description-punctuation", "."]]);
      expect(pairs(checkOne("feat: add thing... "))).toEqual([
        ["commit-description-punctuation", "..."],
        ["commit-subject-whitespace", " "],
      ]);
      expect(pairs(checkOne("feat: add thing!"))).toEqual([]);
      expect(checkOne("feat: add .env support")).toEqual([]);
    });

    it("reports descriptions longer than the limit, counting the description only", () => {
      const long = "x".repeat(DEFAULT_MAX_DESCRIPTION_LENGTH + 1);
      expect(checkOne(`feat: ${long}`)).toEqual([
        {
          subjectIndex: 0,
          rule: "commit-description-length",
          offendingText: long,
          message: `Description is ${long.length} characters; the limit is ${DEFAULT_MAX_DESCRIPTION_LENGTH}.`,
        },
      ]);
      expect(checkOne(`feat: ${"x".repeat(DEFAULT_MAX_DESCRIPTION_LENGTH)}`)).toEqual([]);
      expect(pairs(checkOne("feat: abcdef", { maxDescriptionLength: 5 }))).toEqual([
        ["commit-description-length", "abcdef"],
      ]);
      expect(checkOne("feat(scope)!: abcdef", { maxDescriptionLength: 6 })).toEqual([]);
    });

    it("does not treat a description containing parentheses as a scope", () => {
      expect(checkOne("feat: add (optional) thing")).toEqual([]);
    });
  });

  describe("determinism and ordering", () => {
    it("indexes violations by their position in the injected list", () => {
      const violations = checkConventionalCommitHygiene(["feat: fine", "Feat: add thing", "fix: ok"]);
      expect(violations).toEqual([
        {
          subjectIndex: 1,
          rule: "commit-type-format",
          offendingText: "Feat",
          message: 'Type must be a single lowercase word such as "feat" or "fix".',
        },
      ]);
    });

    it("orders violations by subject index, then rule id, then offending text", () => {
      const violations = checkConventionalCommitHygiene([
        "  fix(api)  : Add thing.",
        "feat:  two spaces",
      ]);
      expect(violations.map((violation) => [violation.subjectIndex, violation.rule])).toEqual([
        [0, "commit-description-case"],
        [0, "commit-description-punctuation"],
        [0, "commit-separator-whitespace"],
        [0, "commit-subject-whitespace"],
        [1, "commit-separator-whitespace"],
      ]);
    });

    it("returns equal results across repeated calls and does not mutate the input", () => {
      const subjects = ["Feat(x y): a.", "fix: b", "  ", "fix: c\nbody", "chore: "];
      const snapshot = [...subjects];
      const first = checkConventionalCommitHygiene(subjects);
      const second = checkConventionalCommitHygiene(subjects);
      expect(first).toEqual(second);
      expect(first.length).toBeGreaterThan(0);
      expect(subjects).toEqual(snapshot);
    });

    it("only emits rule ids from the documented list", () => {
      const violations = checkConventionalCommitHygiene(
        [
          "",
          " feat: thing",
          "feat: x\nbody",
          `feat: ${"x".repeat(130)}`,
          ": thing",
          "123: thing",
          "feature: thing",
          "fix(): thing",
          "fix(Bad): thing",
          "fix(web): thing",
          "feat : thing",
          "feat:  thing",
          "feat:",
          "feat: Thing",
          "feat: thing.",
          "feat",
        ],
        { scopes: ["api", "cli"] },
      );
      const known = new Set<string>(COMMIT_HYGIENE_RULE_IDS);
      expect(new Set(violations.map((violation) => violation.rule))).toEqual(known);
    });
  });

  describe("edge cases", () => {
    it("exposes the defaults for types and limits", () => {
      expect(DEFAULT_COMMIT_TYPES).toEqual([
        "build",
        "chore",
        "ci",
        "docs",
        "feat",
        "fix",
        "perf",
        "refactor",
        "revert",
        "style",
        "test",
      ]);
      expect(DEFAULT_MAX_SUBJECT_LENGTH).toBe(100);
      expect(DEFAULT_MAX_DESCRIPTION_LENGTH).toBe(72);
      expect(new Set(COMMIT_HYGIENE_RULE_IDS).size).toBe(COMMIT_HYGIENE_RULE_IDS.length);
    });

    it("reports entries that are not strings instead of throwing", () => {
      const violations = checkConventionalCommitHygiene([
        "feat: ok",
        undefined as unknown as string,
        42 as unknown as string,
      ]);
      expect(pairs(violations)).toEqual([
        ["commit-type-missing", "undefined"],
        ["commit-type-missing", "42"],
      ]);
      expect(violations.map((violation) => violation.subjectIndex)).toEqual([1, 2]);
    });

    it("returns no violations for non-array input without throwing", () => {
      expect(checkConventionalCommitHygiene(undefined as unknown as string[])).toEqual([]);
    });

    it("treats the options argument as optional", () => {
      expect(checkOne("feat: add thing")).toEqual([]);
      expect(checkOne("feat: add thing", {})).toEqual([]);
    });

    it("checks a mixed list end to end", () => {
      const violations = checkConventionalCommitHygiene([
        "feat: add retry budget",
        "Fix(api): Handle the empty log.",
        "docs: update guide\n\nwith a body line",
        "feat:",
      ]);
      expect(pairs(violations)).toEqual([
        ["commit-description-case", "H"],
        ["commit-description-punctuation", "."],
        ["commit-type-format", "Fix"],
        ["commit-subject-multiline", "docs: update guide\n\nwith a body line"],
        ["commit-description-missing", ""],
      ]);
      expect(violations.map((violation) => violation.subjectIndex)).toEqual([1, 1, 1, 2, 3]);
    });
  });
});
