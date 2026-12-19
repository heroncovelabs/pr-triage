import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPROVAL_LABEL,
  DEFAULT_TRIGGER_LABEL,
  hasTriggerCommand,
  parseIssueLabelTrigger,
} from "../src/issue_label_trigger.js";

interface IssueOverrides {
  number?: unknown;
  state?: string;
  author_association?: string;
  user?: unknown;
  labels?: unknown;
  pull_request?: unknown;
}

function issue(overrides: IssueOverrides = {}): Record<string, unknown> {
  return {
    number: 42,
    title: "Fix flaky parser",
    state: "open",
    user: { login: "maintainer", type: "User" },
    author_association: "MEMBER",
    labels: [{ name: "bug" }],
    ...overrides,
  };
}

const repository = { full_name: "acme/widgets" };

function labeledPayload(
  labelName: string = DEFAULT_TRIGGER_LABEL,
  issueOverrides: IssueOverrides = {},
  sender: unknown = { login: "triager", type: "User" },
): Record<string, unknown> {
  return {
    action: "labeled",
    label: { name: labelName },
    issue: issue(issueOverrides),
    repository,
    sender,
  };
}

function commentPayload(
  body: string,
  association = "OWNER",
  issueOverrides: IssueOverrides = {},
  user: unknown = { login: "owner", type: "User" },
): Record<string, unknown> {
  return {
    action: "created",
    comment: { body, author_association: association, user },
    issue: issue(issueOverrides),
    repository,
    sender: user,
  };
}

describe("parseIssueLabelTrigger: issues events", () => {
  it("triggers when the trigger label is applied to a trusted author's issue", () => {
    expect(parseIssueLabelTrigger("issues", labeledPayload())).toEqual({
      triggered: true,
      source: "label",
      repository: "acme/widgets",
      issueNumber: 42,
      issueTitle: "Fix flaky parser",
      issueAuthor: "maintainer",
      actor: "triager",
      approvedByLabel: false,
    });
  });

  it("matches the trigger label case-insensitively", () => {
    const result = parseIssueLabelTrigger("issues", labeledPayload("Assign-To-ORMAS"));
    expect(result.triggered).toBe(true);
  });

  it("ignores other labels", () => {
    const result = parseIssueLabelTrigger("issues", labeledPayload("bug"));
    expect(result).toMatchObject({ triggered: false, reason: "not_triggered" });
  });

  it("ignores actions other than labeled", () => {
    const payload = { ...labeledPayload(), action: "opened" };
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      triggered: false,
      reason: "unsupported_action",
    });
  });

  it("requires explicit approval for issues opened by untrusted authors", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, {
      user: { login: "drive-by", type: "User" },
      author_association: "NONE",
    });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      triggered: false,
      reason: "approval_required",
    });
  });

  it("accepts untrusted authors once the approval label is present", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, {
      user: { login: "drive-by", type: "User" },
      author_association: "CONTRIBUTOR",
      labels: [{ name: DEFAULT_APPROVAL_LABEL }, { name: DEFAULT_TRIGGER_LABEL }],
    });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      triggered: true,
      issueAuthor: "drive-by",
      approvedByLabel: true,
    });
  });

  it("treats bot-authored issues as untrusted even with a trusted association", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, {
      user: { login: "dependabot[bot]", type: "Bot" },
      author_association: "MEMBER",
    });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      reason: "approval_required",
    });
  });

  it("rejects labels applied by bots", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, {}, { login: "automation[bot]" });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      triggered: false,
      reason: "bot_actor",
    });
  });

  it("skips closed issues", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, { state: "closed" });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({ reason: "issue_closed" });
  });

  it("skips pull requests", () => {
    const payload = labeledPayload(DEFAULT_TRIGGER_LABEL, { pull_request: { url: "x" } });
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({ reason: "pull_request" });
  });

  it("honours custom trigger and approval labels", () => {
    const payload = labeledPayload("bot-please", {
      author_association: "NONE",
      labels: ["ok-to-run"],
    });
    const result = parseIssueLabelTrigger("issues", payload, {
      triggerLabel: "bot-please",
      approvalLabel: "ok-to-run",
    });
    expect(result).toMatchObject({ triggered: true, approvedByLabel: true });
  });
});

describe("parseIssueLabelTrigger: issue_comment events", () => {
  it("triggers on a command line from a trusted commenter", () => {
    const payload = commentPayload("Looks good.\r\n  /assign-to-ormas  \r\nthanks");
    expect(parseIssueLabelTrigger("issue_comment", payload)).toEqual({
      triggered: true,
      source: "comment",
      repository: "acme/widgets",
      issueNumber: 42,
      issueTitle: "Fix flaky parser",
      issueAuthor: "maintainer",
      actor: "owner",
      approvedByLabel: false,
    });
  });

  it("does not trigger when the command is only mentioned inline", () => {
    const payload = commentPayload("please do not run /assign-to-ormas yet");
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "not_triggered",
    });
  });

  it.each(["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER"])(
    "rejects commenters with association %s",
    (association) => {
      const payload = commentPayload("/assign-to-ormas", association);
      expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
        triggered: false,
        reason: "actor_not_permitted",
      });
    },
  );

  it("rejects commenters whose association is missing", () => {
    const payload = commentPayload("/assign-to-ormas");
    delete (payload.comment as Record<string, unknown>).author_association;
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "actor_not_permitted",
    });
  });

  it("rejects bot commenters", () => {
    const payload = commentPayload("/assign-to-ormas", "MEMBER", {}, {
      login: "ci",
      type: "Bot",
    });
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "bot_actor",
    });
  });

  it("still requires approval when a trusted commenter targets an untrusted issue", () => {
    const payload = commentPayload("/assign-to-ormas", "COLLABORATOR", {
      author_association: "NONE",
    });
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "approval_required",
    });
  });

  it("ignores edited and deleted comments", () => {
    const payload = { ...commentPayload("/assign-to-ormas"), action: "edited" };
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "unsupported_action",
    });
  });

  it("skips comments on pull requests", () => {
    const payload = commentPayload("/assign-to-ormas", "OWNER", { pull_request: {} });
    expect(parseIssueLabelTrigger("issue_comment", payload)).toMatchObject({
      reason: "pull_request",
    });
  });

  it("allows narrowing the trusted associations", () => {
    const payload = commentPayload("/assign-to-ormas", "COLLABORATOR", {
      author_association: "OWNER",
    });
    const result = parseIssueLabelTrigger("issue_comment", payload, {
      trustedAssociations: ["owner"],
    });
    expect(result).toMatchObject({ reason: "actor_not_permitted" });
  });
});

describe("parseIssueLabelTrigger: malformed input", () => {
  it("skips unsupported events", () => {
    expect(parseIssueLabelTrigger("push", labeledPayload())).toMatchObject({
      reason: "unsupported_event",
    });
  });

  it.each([null, undefined, "issues", 7, []])("rejects non-object payload %j", (payload) => {
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      triggered: false,
      reason: "malformed_payload",
    });
  });

  it.each([
    ["missing issue", { ...labeledPayload(), issue: undefined }],
    ["non-integer issue number", labeledPayload(DEFAULT_TRIGGER_LABEL, { number: 1.5 })],
    ["string issue number", labeledPayload(DEFAULT_TRIGGER_LABEL, { number: "42" })],
    ["missing issue author", labeledPayload(DEFAULT_TRIGGER_LABEL, { user: null })],
    ["missing repository", { ...labeledPayload(), repository: {} }],
    ["missing label", { ...labeledPayload(), label: undefined }],
    ["missing sender", { ...labeledPayload(), sender: undefined }],
  ])("rejects issues payload with %s", (_name, payload) => {
    expect(parseIssueLabelTrigger("issues", payload)).toMatchObject({
      reason: "malformed_payload",
    });
  });

  it("rejects comment payloads without a body or user", () => {
    const noBody = { ...commentPayload(""), comment: { author_association: "OWNER" } };
    expect(parseIssueLabelTrigger("issue_comment", noBody)).toMatchObject({
      reason: "malformed_payload",
    });
    const noUser = commentPayload("/assign-to-ormas", "OWNER", {}, null);
    expect(parseIssueLabelTrigger("issue_comment", noUser)).toMatchObject({
      reason: "malformed_payload",
    });
  });
});

describe("hasTriggerCommand", () => {
  it("matches whole lines case-insensitively", () => {
    expect(hasTriggerCommand("/Assign-To-Ormas")).toBe(true);
    expect(hasTriggerCommand("intro\n\t/assign-to-ormas\n")).toBe(true);
  });

  it("rejects partial or prefixed matches", () => {
    expect(hasTriggerCommand("/assign-to-ormas-now")).toBe(false);
    expect(hasTriggerCommand("> /assign-to-ormas")).toBe(false);
    expect(hasTriggerCommand("")).toBe(false);
  });

  it("supports custom commands", () => {
    expect(hasTriggerCommand("/go", "/go")).toBe(true);
  });
});
