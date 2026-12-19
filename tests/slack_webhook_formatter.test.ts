import { describe, expect, it } from "vitest";
import { buildTriageReport } from "../src/index.js";
import {
  DEFAULT_MAX_FINDINGS,
  formatSlackAlert,
  serializeSlackPayload,
  SLACK_HEADER_MAX_CHARS,
  SLACK_MAX_FINDINGS,
  SLACK_SECTION_MAX_CHARS,
  truncateText,
  type SlackBlock,
} from "../src/slack_webhook_formatter.js";
import type { FailureFinding, TriageReport } from "../src/types.js";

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

function report(findings: FailureFinding[], command: string | null = "npx vitest run tests/a.test.ts"): TriageReport {
  return { schemaVersion: "0.1", ecosystem: findings[0]?.ecosystem ?? "unknown", findings, suggestedVerifyCommand: command };
}

function blockText(block: SlackBlock): string {
  if (block.type === "header" || block.type === "section") return block.text.text;
  if (block.type === "context") return block.elements.map((element) => element.text).join("\n");
  return "";
}

function findingSections(blocks: SlackBlock[]): SlackBlock[] {
  return blocks.filter((block) => block.type === "section");
}

// Built from parts so no full credential literal appears in the source.
const GITHUB_TOKEN = "ghp" + "_" + "a1B2".repeat(9);
const AWS_KEY_ID = "AKIA" + "ABCD".repeat(4);

describe("formatSlackAlert", () => {
  it("renders a header, one section per finding, the verify command and links", () => {
    const payload = formatSlackAlert(
      buildTriageReport([finding(), finding({ file: "tests/b.test.ts", line: 9, testName: "subtracts" })], "npx vitest run"),
      { repository: "octo/app", pullNumber: 42, pullUrl: "https://github.com/octo/app/pull/42", runUrl: "https://ci.example/run/7" },
    );

    expect(payload.text).toBe("PR regression in octo/app #42: 2 failures (vitest)");
    expect(payload.blocks).toEqual([
      { type: "header", text: { type: "plain_text", text: "PR regression in octo/app #42: 2 failures (vitest)" } },
      { type: "section", text: { type: "mrkdwn", text: "*tests/a.test.ts:5* — adds\n>Expected 1 to be 2" } },
      { type: "section", text: { type: "mrkdwn", text: "*tests/b.test.ts:9* — subtracts\n>Expected 1 to be 2" } },
      { type: "context", elements: [{ type: "mrkdwn", text: "Verify with: `npx vitest run`" }] },
      {
        type: "context",
        elements: [
          { type: "mrkdwn", text: "<https://github.com/octo/app/pull/42|View pull request> · <https://ci.example/run/7|View CI run>" },
        ],
      },
    ]);
  });

  it("is deterministic and serializes to valid JSON", () => {
    const input = report([finding(), finding({ line: 6 })]);
    const first = serializeSlackPayload(formatSlackAlert(input, { repository: "octo/app" }));
    const second = serializeSlackPayload(formatSlackAlert(input, { repository: "octo/app" }));
    expect(first).toBe(second);
    expect(JSON.parse(first)).toEqual(formatSlackAlert(input, { repository: "octo/app" }));
  });

  it("renders a passing headline with no finding or verify blocks for an empty report", () => {
    const payload = formatSlackAlert(report([]));
    expect(payload.text).toBe("PR regression check passed");
    expect(payload.blocks).toEqual([{ type: "header", text: { type: "plain_text", text: "PR regression check passed" } }]);
  });

  it("uses singular wording for one failure and handles missing location fields", () => {
    const payload = formatSlackAlert(report([finding({ file: null, line: null, testName: null, summary: "  boom  " })], null));
    expect(payload.text).toBe("PR regression: 1 failure (vitest)");
    expect(payload.blocks.map(blockText)).toEqual(["PR regression: 1 failure (vitest)", "*(unknown location)*\n>boom"]);
  });

  it("omits the line number when only the file is known", () => {
    const payload = formatSlackAlert(report([finding({ line: null })]));
    expect(blockText(payload.blocks[1])).toBe("*tests/a.test.ts* — adds\n>Expected 1 to be 2");
  });

  it("quotes every line of a multi-line summary", () => {
    const payload = formatSlackAlert(report([finding({ summary: "line one\nline two" })]));
    expect(blockText(payload.blocks[1])).toBe("*tests/a.test.ts:5* — adds\n>line one\n>line two");
  });

  it("escapes Slack mrkdwn control characters from report text", () => {
    const payload = formatSlackAlert(report([finding({ testName: "a <b> & c", summary: "<!channel> ping" })]));
    expect(blockText(payload.blocks[1])).toBe("*tests/a.test.ts:5* — a &lt;b&gt; &amp; c\n>&lt;!channel&gt; ping");
  });

  it("escapes the mrkdwn fallback text but keeps the plain_text header literal", () => {
    const payload = formatSlackAlert(report([]), { repository: "<!here>" });
    expect(payload.text).toBe("PR regression check passed in &lt;!here&gt;");
    expect(blockText(payload.blocks[0])).toBe("PR regression check passed in <!here>");
  });

  it("neutralizes backticks in the verify command so the code span stays closed", () => {
    const payload = formatSlackAlert(report([finding()], "echo `whoami`"));
    expect(blockText(payload.blocks[2])).toBe("Verify with: `echo 'whoami'`");
  });

  it("collapses findings beyond the default limit into an overflow note", () => {
    const findings = Array.from({ length: DEFAULT_MAX_FINDINGS + 3 }, (_, index) => finding({ line: index + 1 }));
    const payload = formatSlackAlert(report(findings, null));
    expect(findingSections(payload.blocks)).toHaveLength(DEFAULT_MAX_FINDINGS);
    expect(blockText(payload.blocks[payload.blocks.length - 1])).toBe("…and 3 more findings not shown");
  });

  it("uses singular wording when exactly one finding is hidden", () => {
    const payload = formatSlackAlert(report([finding(), finding({ line: 6 })], null), { maxFindings: 1 });
    expect(blockText(payload.blocks[payload.blocks.length - 1])).toBe("…and 1 more finding not shown");
  });

  it("clamps maxFindings into the supported range", () => {
    const findings = Array.from({ length: 100 }, (_, index) => finding({ line: index + 1 }));
    expect(findingSections(formatSlackAlert(report(findings), { maxFindings: 1000 }).blocks)).toHaveLength(SLACK_MAX_FINDINGS);
    expect(findingSections(formatSlackAlert(report(findings), { maxFindings: -5 }).blocks)).toHaveLength(0);
    expect(findingSections(formatSlackAlert(report(findings), { maxFindings: 2.9 }).blocks)).toHaveLength(2);
    expect(findingSections(formatSlackAlert(report(findings), { maxFindings: Number.NaN }).blocks)).toHaveLength(
      DEFAULT_MAX_FINDINGS,
    );
  });

  it("stays within Slack's block count and text length limits for huge reports", () => {
    const huge = "x".repeat(10_000);
    const findings = Array.from({ length: 500 }, (_, index) =>
      finding({ line: index + 1, testName: huge, summary: huge }),
    );
    const payload = formatSlackAlert(report(findings, huge), { repository: "r".repeat(500), maxFindings: 1000 });

    expect(payload.blocks.length).toBeLessThanOrEqual(50);
    const header = payload.blocks[0];
    expect(header.type === "header" && header.text.text.length).toBeLessThanOrEqual(SLACK_HEADER_MAX_CHARS);
    for (const block of payload.blocks) {
      expect(blockText(block).length).toBeLessThanOrEqual(SLACK_SECTION_MAX_CHARS);
    }
    expect(blockText(payload.blocks[1]).endsWith("…")).toBe(true);
  });

  it("redacts secrets in findings, the verify command and the repository name", () => {
    const payload = formatSlackAlert(
      report(
        [finding({ testName: `uses ${AWS_KEY_ID}`, summary: `Authorization: Bearer hunter2\ntoken=${GITHUB_TOKEN}` })],
        `GH_TOKEN=${GITHUB_TOKEN} npm test`,
      ),
      { repository: `https://bot:hunter2@git.example/octo/app` },
    );
    const json = serializeSlackPayload(payload);

    expect(json).not.toContain(GITHUB_TOKEN);
    expect(json).not.toContain(AWS_KEY_ID);
    expect(json).not.toContain("hunter2");
    expect(blockText(payload.blocks[1])).toBe(
      "*tests/a.test.ts:5* — uses [REDACTED]\n>Authorization: Bearer [REDACTED]\n>token=[REDACTED]",
    );
    expect(blockText(payload.blocks[2])).toBe("Verify with: `GH_TOKEN=[REDACTED] npm test`");
  });

  it("redacts before truncating so a secret cut at the limit is never partially leaked", () => {
    const summary = "y".repeat(SLACK_SECTION_MAX_CHARS - 40) + ` ${GITHUB_TOKEN}`;
    const payload = formatSlackAlert(report([finding({ summary })]));
    const text = blockText(payload.blocks[1]);
    expect(text).not.toContain(GITHUB_TOKEN.slice(0, 12));
    expect(text.length).toBeLessThanOrEqual(SLACK_SECTION_MAX_CHARS);
  });

  it("only links http(s) URLs without embedded credentials", () => {
    const payload = formatSlackAlert(report([finding()], null), {
      pullUrl: "javascript:alert(1)",
      runUrl: "https://bot:hunter2@ci.example/run/1",
    });
    expect(payload.blocks.map(blockText).join("\n")).not.toContain("View");

    const linked = formatSlackAlert(report([finding()], null), { runUrl: "  https://ci.example/run/1  " });
    expect(blockText(linked.blocks[linked.blocks.length - 1])).toBe("<https://ci.example/run/1|View CI run>");
  });

  it("rejects URLs that could break out of the Slack link syntax", () => {
    const payload = formatSlackAlert(report([finding()], null), { runUrl: "https://ci.example/run|<!here>" });
    expect(payload.blocks.map(blockText).join("\n")).not.toContain("View CI run");
  });

  it("does not mutate the input report", () => {
    const input = report([finding({ summary: `token ${GITHUB_TOKEN}` })]);
    const snapshot = JSON.parse(JSON.stringify(input));
    formatSlackAlert(input);
    expect(input).toEqual(snapshot);
  });
});

describe("truncateText", () => {
  it("returns text within the limit unchanged", () => {
    expect(truncateText("short", 5)).toBe("short");
  });

  it("appends an ellipsis and respects the limit", () => {
    expect(truncateText("abcdefgh", 5)).toBe("abcd…");
  });

  it("never splits a surrogate pair", () => {
    expect(truncateText("ab😀cd", 4)).toBe("ab…");
  });

  it("drops a trailing partial HTML entity", () => {
    expect(truncateText("ab&amp;cdef", 6)).toBe("ab…");
  });
});
