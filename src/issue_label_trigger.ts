// Detects the opt-in `assign-to-ormas` trigger in GitHub webhook payloads.
//
// Zero runtime dependencies. Two events can request work on an issue:
//   - `issues` / `labeled` with the trigger label, and
//   - `issue_comment` / `created` whose body has a `/assign-to-ormas` line.
// Both are guarded: the actor (labeler or commenter) must hold write-level
// repository access, and an issue opened by someone without that access must
// additionally carry the explicit approval label before it is accepted, so an
// untrusted issue body is never acted on without a maintainer's sign-off.
// The payload is treated as untrusted `unknown` input and never throws.

export const DEFAULT_TRIGGER_LABEL = "assign-to-ormas";
export const DEFAULT_APPROVAL_LABEL = "ormas-approved";
export const DEFAULT_COMMAND = "/assign-to-ormas";
/** Author associations GitHub reports for users with write access or above. */
export const DEFAULT_TRUSTED_ASSOCIATIONS: readonly string[] = [
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
];

export type IssueTriggerSource = "label" | "comment";

export type IssueTriggerSkipReason =
  | "unsupported_event"
  | "unsupported_action"
  | "malformed_payload"
  | "not_triggered"
  | "pull_request"
  | "issue_closed"
  | "bot_actor"
  | "actor_not_permitted"
  | "approval_required";

export interface IssueTrigger {
  triggered: true;
  source: IssueTriggerSource;
  repository: string;
  issueNumber: number;
  issueTitle: string;
  issueAuthor: string;
  actor: string;
  /** True when the issue author was untrusted and the approval label let it through. */
  approvedByLabel: boolean;
}

export interface IssueTriggerSkip {
  triggered: false;
  reason: IssueTriggerSkipReason;
  detail: string;
}

export type IssueTriggerResult = IssueTrigger | IssueTriggerSkip;

export interface IssueTriggerOptions {
  triggerLabel?: string;
  approvalLabel?: string;
  command?: string;
  trustedAssociations?: readonly string[];
}

interface ParsedUser {
  login: string;
  isBot: boolean;
}

interface ParsedIssue {
  number: number;
  title: string;
  state: string;
  author: ParsedUser;
  authorAssociation: string;
  labels: string[];
  isPullRequest: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function parseUser(value: unknown): ParsedUser | null {
  if (!isRecord(value)) return null;
  const login = stringField(value, "login");
  if (!login) return null;
  return { login, isBot: value.type === "Bot" || login.endsWith("[bot]") };
}

function parseLabelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const label of value) {
    if (typeof label === "string") names.push(label);
    else if (isRecord(label) && typeof label.name === "string") names.push(label.name);
  }
  return names;
}

function parseIssue(value: unknown): ParsedIssue | null {
  if (!isRecord(value)) return null;
  const number = value.number;
  const author = parseUser(value.user);
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0 || !author) {
    return null;
  }
  return {
    number,
    title: stringField(value, "title") ?? "",
    state: stringField(value, "state") ?? "open",
    author,
    authorAssociation: stringField(value, "author_association") ?? "NONE",
    labels: parseLabelNames(value.labels),
    isPullRequest: value.pull_request !== undefined && value.pull_request !== null,
  };
}

// Label names are case-insensitive on GitHub.
function sameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** True when some line of `body` is exactly the command (surrounding whitespace ignored). */
export function hasTriggerCommand(body: string, command: string = DEFAULT_COMMAND): boolean {
  const wanted = command.trim().toLowerCase();
  return body.split(/\r?\n/).some((line) => line.trim().toLowerCase() === wanted);
}

function skip(reason: IssueTriggerSkipReason, detail: string): IssueTriggerSkip {
  return { triggered: false, reason, detail };
}

/**
 * Decides whether a webhook delivery asks ormas to take an issue.
 * `eventName` is the `X-GitHub-Event` header (or `GITHUB_EVENT_NAME`).
 */
export function parseIssueLabelTrigger(
  eventName: string,
  payload: unknown,
  options: IssueTriggerOptions = {},
): IssueTriggerResult {
  const triggerLabel = options.triggerLabel ?? DEFAULT_TRIGGER_LABEL;
  const approvalLabel = options.approvalLabel ?? DEFAULT_APPROVAL_LABEL;
  const command = options.command ?? DEFAULT_COMMAND;
  const trusted = new Set(
    (options.trustedAssociations ?? DEFAULT_TRUSTED_ASSOCIATIONS).map((a) => a.toUpperCase()),
  );

  if (eventName !== "issues" && eventName !== "issue_comment") {
    return skip("unsupported_event", `event "${eventName}" is not handled`);
  }
  if (!isRecord(payload)) return skip("malformed_payload", "payload is not an object");

  const action = stringField(payload, "action");
  const expectedAction = eventName === "issues" ? "labeled" : "created";
  if (action !== expectedAction) {
    return skip("unsupported_action", `${eventName} action "${String(action)}" is not handled`);
  }

  const issue = parseIssue(payload.issue);
  if (!issue) return skip("malformed_payload", "issue number or author is missing");
  const repository =
    isRecord(payload.repository) ? stringField(payload.repository, "full_name") : null;
  if (!repository) return skip("malformed_payload", "repository.full_name is missing");

  let source: IssueTriggerSource;
  let actor: ParsedUser | null;
  // Null when the event itself proves the actor's permission.
  let actorAssociation: string | null = null;
  if (eventName === "issues") {
    const labelName = isRecord(payload.label) ? stringField(payload.label, "name") : null;
    if (labelName === null) return skip("malformed_payload", "label.name is missing");
    if (!sameLabel(labelName, triggerLabel)) {
      return skip("not_triggered", `label "${labelName}" is not the trigger label`);
    }
    source = "label";
    // Applying labels requires triage access, so the sender needs no
    // association check; the issue author is still checked below.
    actor = parseUser(payload.sender);
  } else {
    const comment = isRecord(payload.comment) ? payload.comment : null;
    const body = comment ? stringField(comment, "body") : null;
    if (comment === null || body === null) {
      return skip("malformed_payload", "comment.body is missing");
    }
    if (!hasTriggerCommand(body, command)) {
      return skip("not_triggered", `comment does not contain ${command}`);
    }
    source = "comment";
    actor = parseUser(comment.user);
    actorAssociation = stringField(comment, "author_association") ?? "NONE";
  }

  if (!actor) return skip("malformed_payload", "actor login is missing");
  if (issue.isPullRequest) return skip("pull_request", "pull requests cannot be assigned");
  if (issue.state !== "open") return skip("issue_closed", `issue #${issue.number} is not open`);
  if (actor.isBot) return skip("bot_actor", `bot ${actor.login} cannot trigger assignment`);
  if (actorAssociation !== null && !trusted.has(actorAssociation.toUpperCase())) {
    return skip("actor_not_permitted", `${actor.login} (${actorAssociation}) lacks write access`);
  }

  const authorTrusted =
    !issue.author.isBot && trusted.has(issue.authorAssociation.toUpperCase());
  const approved = issue.labels.some((label) => sameLabel(label, approvalLabel));
  if (!authorTrusted && !approved) {
    return skip(
      "approval_required",
      `issue author ${issue.author.login} is untrusted; add the "${approvalLabel}" label to approve`,
    );
  }

  return {
    triggered: true,
    source,
    repository,
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueAuthor: issue.author.login,
    actor: actor.login,
    approvedByLabel: !authorTrusted,
  };
}
