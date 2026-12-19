import { describe, expect, it } from "vitest";
import {
  findPriorGitlabNote,
  GITLAB_NOTE_MARKER,
  isGitlabStickyNote,
  planGitlabNoteRequest,
  readGitlabMrContext,
  renderGitlabMrNote,
  renderJunitSummary,
  summarizeJunit,
  type GitlabMrContext,
  type GitlabNote,
} from "../src/gitlab_mr_renderer.js";
import { buildTriageReport } from "../src/index.js";
import { parseJunitXml } from "../src/junit.js";
import { STICKY_MARKER } from "../src/pr_comment_renderer.js";
import type { FailureFinding } from "../src/types.js";

function finding(overrides: Partial<FailureFinding> = {}): FailureFinding {
  return {
    ecosystem: "vitest",
    file: "tests/a.test.ts",
    line: 5,
    testName: "adds",
    summary: "Expected 1 to be 2",
    ...overrides,
  };
}

const JUNIT_XML = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="a" time="1.25">
    <testcase name="ok" />
    <testcase name="bad"><failure message="boom" /></testcase>
    <testcase name="later"><skipped /></testcase>
  </testsuite>
  <testsuite name="b" time="0.5">
    <testcase name="crash"><error message="oops" /></testcase>
    <testcase name="fine" />
  </testsuite>
</testsuites>`;

const CONTEXT: GitlabMrContext = {
  apiUrl: "https://gitlab.example.com/api/v4",
  projectId: "group/project",
  mergeRequestIid: 7,
};

describe("summarizeJunit", () => {
  it("totals test case outcomes and durations across suites", () => {
    expect(summarizeJunit(parseJunitXml(JUNIT_XML))).toEqual({
      suites: 2,
      tests: 5,
      passed: 2,
      failures: 1,
      errors: 1,
      skipped: 1,
      durationSeconds: 1.75,
    });
  });

  it("returns zeros and a null duration for no suites", () => {
    expect(summarizeJunit([])).toEqual({
      suites: 0,
      tests: 0,
      passed: 0,
      failures: 0,
      errors: 0,
      skipped: 0,
      durationSeconds: null,
    });
  });

  it("ignores suites without a duration when summing", () => {
    const suites = parseJunitXml(
      '<testsuite name="a"><testcase name="x"/></testsuite><testsuite name="b" time="2"><testcase name="y"/></testsuite>',
    );
    expect(summarizeJunit(suites).durationSeconds).toBe(2);
  });
});

describe("renderJunitSummary", () => {
  it("lists only non-zero problem counts", () => {
    expect(renderJunitSummary(summarizeJunit(parseJunitXml(JUNIT_XML)))).toBe(
      "JUnit: 5 tests, 2 passed, 1 failed, 1 error, 1 skipped in 1.75s",
    );
  });

  it("uses singular nouns and omits an unknown duration", () => {
    const summary = summarizeJunit(parseJunitXml('<testsuite><testcase name="x"/></testsuite>'));
    expect(renderJunitSummary(summary)).toBe("JUnit: 1 test, 1 passed");
  });

  it("reports when no test cases were found", () => {
    expect(renderJunitSummary(summarizeJunit([]))).toBe("JUnit: no test cases reported");
  });
});

describe("renderGitlabMrNote", () => {
  const report = buildTriageReport(
    [finding(), finding({ file: "tests/b.test.ts", line: 10, testName: "b", summary: "boom" })],
    "npx vitest run",
  );

  it("renders the triage comment under the GitLab marker", () => {
    expect(renderGitlabMrNote(report)).toBe(
      [
        GITLAB_NOTE_MARKER,
        "### PR triage: 2 failures (vitest)",
        "- `tests/a.test.ts:5` **adds**: Expected 1 to be 2",
        "- `tests/b.test.ts:10` **b**: boom",
        "",
        "Verify locally: `npx vitest run`",
        "",
        "<details>",
        "<summary>All findings (2)</summary>",
        "",
        "- `tests/a.test.ts:5` **adds**: Expected 1 to be 2",
        "- `tests/b.test.ts:10` **b**: boom",
        "",
        "</details>",
        "",
      ].join("\n"),
    );
  });

  it("does not carry the GitHub sticky marker", () => {
    expect(renderGitlabMrNote(report)).not.toContain(STICKY_MARKER);
  });

  it("places the JUnit summary and pipeline link below the headline", () => {
    const body = renderGitlabMrNote(report, {
      junitSuites: parseJunitXml(JUNIT_XML),
      pipelineUrl: "https://gitlab.example.com/group/project/-/pipelines/42",
    });
    expect(body.split("\n").slice(0, 8)).toEqual([
      GITLAB_NOTE_MARKER,
      "### PR triage: 2 failures (vitest)",
      "",
      "JUnit: 5 tests, 2 passed, 1 failed, 1 error, 1 skipped in 1.75s",
      "",
      "[View pipeline](https://gitlab.example.com/group/project/-/pipelines/42)",
      "",
      "- `tests/a.test.ts:5` **adds**: Expected 1 to be 2",
    ]);
    expect(body.endsWith("</details>\n")).toBe(true);
  });

  it("renders the all-clear note with a JUnit summary", () => {
    const body = renderGitlabMrNote(buildTriageReport([]), { junitSuites: [] });
    expect(body).toBe(
      `${GITLAB_NOTE_MARKER}\n### PR triage: all clear\n\nJUnit: no test cases reported\n\nNo failures found.\n`,
    );
  });

  it("drops pipeline URLs that are not http(s)", () => {
    const clean = renderGitlabMrNote(report);
    expect(renderGitlabMrNote(report, { pipelineUrl: "javascript:alert(1)" })).toBe(clean);
    expect(renderGitlabMrNote(report, { pipelineUrl: "  " })).toBe(clean);
  });

  it("encodes characters that would break the link destination", () => {
    const body = renderGitlabMrNote(report, { pipelineUrl: "https://x.test/p)<b>" });
    expect(body).toContain("[View pipeline](https://x.test/p%29%3Cb%3E)");
  });

  it("is deterministic", () => {
    const options = { junitSuites: parseJunitXml(JUNIT_XML) };
    expect(renderGitlabMrNote(report, options)).toBe(renderGitlabMrNote(report, options));
  });
});

describe("isGitlabStickyNote", () => {
  it("matches bodies that start with the marker", () => {
    expect(isGitlabStickyNote(`  ${GITLAB_NOTE_MARKER}\nbody`)).toBe(true);
    expect(isGitlabStickyNote(`quoted ${GITLAB_NOTE_MARKER}`)).toBe(false);
    expect(isGitlabStickyNote(STICKY_MARKER)).toBe(false);
    expect(isGitlabStickyNote(null)).toBe(false);
    expect(isGitlabStickyNote(undefined)).toBe(false);
  });
});

describe("findPriorGitlabNote", () => {
  const sticky = `${GITLAB_NOTE_MARKER}\nold`;

  it("returns the first sticky note in input order", () => {
    const notes: GitlabNote[] = [
      { id: 1, body: "lgtm" },
      { id: 2, body: sticky },
      { id: 3, body: sticky },
    ];
    expect(findPriorGitlabNote(notes)?.id).toBe(2);
  });

  it("skips system notes", () => {
    const notes: GitlabNote[] = [
      { id: 1, body: sticky, system: true },
      { id: 2, body: sticky, system: false },
    ];
    expect(findPriorGitlabNote(notes)?.id).toBe(2);
  });

  it("filters by author username", () => {
    const notes: GitlabNote[] = [
      { id: 1, body: sticky, author: { username: "alice" } },
      { id: 2, body: sticky, author: null },
      { id: 3, body: sticky, author: { username: "triage-bot" } },
    ];
    expect(findPriorGitlabNote(notes, { authorUsername: "triage-bot" })?.id).toBe(3);
  });

  it("returns null when no note matches", () => {
    expect(findPriorGitlabNote([])).toBeNull();
    expect(findPriorGitlabNote([{ id: 1, body: null }, { id: 2 }])).toBeNull();
  });
});

describe("readGitlabMrContext", () => {
  const env = {
    CI_API_V4_URL: "https://gitlab.example.com/api/v4/",
    CI_PROJECT_ID: "123",
    CI_MERGE_REQUEST_IID: "7",
  };

  it("reads merge request pipeline variables", () => {
    expect(readGitlabMrContext(env)).toEqual({
      apiUrl: "https://gitlab.example.com/api/v4",
      projectId: "123",
      mergeRequestIid: 7,
    });
  });

  it("returns null outside merge request pipelines", () => {
    expect(readGitlabMrContext({ ...env, CI_MERGE_REQUEST_IID: undefined })).toBeNull();
    expect(readGitlabMrContext({ ...env, CI_PROJECT_ID: " " })).toBeNull();
    expect(readGitlabMrContext({ ...env, CI_API_V4_URL: undefined })).toBeNull();
    expect(readGitlabMrContext({})).toBeNull();
  });

  it("rejects malformed merge request iids", () => {
    for (const iid of ["0", "-1", "7a", "1.5", "99999999999999999999"]) {
      expect(readGitlabMrContext({ ...env, CI_MERGE_REQUEST_IID: iid })).toBeNull();
    }
  });
});

describe("planGitlabNoteRequest", () => {
  const notesUrl = "https://gitlab.example.com/api/v4/projects/group%2Fproject/merge_requests/7/notes";
  const body = `${GITLAB_NOTE_MARKER}\nnew`;

  it("creates a note when none exists", () => {
    expect(planGitlabNoteRequest(CONTEXT, [{ id: 1, body: "hi" }], body)).toEqual({
      method: "POST",
      url: notesUrl,
      body: JSON.stringify({ body }),
    });
  });

  it("updates the prior sticky note", () => {
    const notes: GitlabNote[] = [{ id: 9, body: `${GITLAB_NOTE_MARKER}\nold` }];
    expect(planGitlabNoteRequest(CONTEXT, notes, body)).toEqual({
      method: "PUT",
      url: `${notesUrl}/9`,
      body: JSON.stringify({ body }),
    });
  });

  it("returns null when the prior note is unchanged", () => {
    expect(planGitlabNoteRequest(CONTEXT, [{ id: 9, body }], body)).toBeNull();
  });

  it("prepends the marker when missing", () => {
    const request = planGitlabNoteRequest(CONTEXT, [], "plain");
    expect(JSON.parse(request?.body ?? "{}")).toEqual({ body: `${GITLAB_NOTE_MARKER}\nplain` });
  });

  it("only reuses notes from the given author", () => {
    const notes: GitlabNote[] = [{ id: 9, body: `${GITLAB_NOTE_MARKER}\nold`, author: { username: "alice" } }];
    expect(planGitlabNoteRequest(CONTEXT, notes, body, { authorUsername: "triage-bot" })?.method).toBe("POST");
  });

  it("works end to end with a rendered note", () => {
    const rendered = renderGitlabMrNote(buildTriageReport([finding()]));
    const request = planGitlabNoteRequest(CONTEXT, [], rendered);
    expect(JSON.parse(request?.body ?? "{}")).toEqual({ body: rendered });
  });
});
