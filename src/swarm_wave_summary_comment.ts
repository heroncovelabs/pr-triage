// Sticky PR/issue summary comment for one Verified Swarm Execution wave.
//
// The comment opens with a hidden HTML marker so later runs can find and edit
// their own comment, then shows a headline, a file-disjointness badge, the
// merged-without-repair tally and a per-task table (status, receipt id and
// passed deterministic checks). Only the fields below are rendered, and any
// model or provider name appearing in free text is redacted, so the comment
// never names one. Output does not depend on task or check input order.

export const SWARM_WAVE_MARKER = "<!-- verified-swarm-wave:v1 -->";

export type SwarmTaskStatus = "merged" | "verified" | "failed" | "pending" | "skipped";

export interface SwarmWaveTask {
  id: string;
  title?: string | null;
  status: SwarmTaskStatus;
  receiptId?: string | null;
  // Names of deterministic checks that passed for this task.
  passedChecks?: readonly string[];
  // True when the task needed a repair round before it could merge.
  repaired?: boolean;
  // Repository-relative paths written by the task.
  files?: readonly string[];
}

export interface SwarmWave {
  waveId: string | number;
  tasks: readonly SwarmWaveTask[];
}

const STATUS_LABELS: Record<SwarmTaskStatus, string> = {
  merged: "✅ merged",
  verified: "☑️ verified",
  failed: "❌ failed",
  pending: "⏳ pending",
  skipped: "⏭️ skipped",
};

const REDACTED = "[redacted]";

// Provider and model-family names, each optionally followed by a version suffix
// such as "-4o" or "-3.5-sonnet".
const MODEL_OR_PROVIDER =
  /\b(?:anthropic|openai|claude|gpt|chatgpt|gemini|mistral|mixtral|llama|deepseek|cohere|grok|qwen)(?:[-.][\w.-]*)?\b/gi;

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function redact(text: string): string {
  return text.replace(MODEL_OR_PROVIDER, REDACTED);
}

// Collapses whitespace, redacts model/provider names and escapes HTML and table
// pipes so free text can neither break the layout nor inject tags (or a fake marker).
function inlineText(text: string): string {
  return redact(text.replace(/\s+/g, " ").trim())
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|");
}

// Wraps `text` in a code span whose fence is longer than any backtick run in it.
// Pipes are escaped because GitHub splits table cells on them even inside code.
function codeSpan(text: string): string {
  const clean = redact(text.replace(/\s+/g, " ").trim()).replace(/\|/g, "\\|");
  const longestRun = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = longestRun > 0 ? " " : "";
  return `${fence}${pad}${clean}${pad}${fence}`;
}

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

// Paths written by more than one task, sorted.
function overlappingFiles(tasks: readonly SwarmWaveTask[]): string[] {
  const owners = new Map<string, Set<string>>();
  for (const task of tasks) {
    for (const file of task.files ?? []) {
      const path = normalizePath(file);
      if (path === "") continue;
      const ids = owners.get(path) ?? new Set<string>();
      ids.add(task.id);
      owners.set(path, ids);
    }
  }
  return [...owners.entries()]
    .filter(([, ids]) => ids.size > 1)
    .map(([path]) => path)
    .sort(compareStrings);
}

function disjointnessBadge(tasks: readonly SwarmWaveTask[]): string {
  const overlaps = overlappingFiles(tasks);
  if (overlaps.length === 0) return "**File-disjoint:** ✅ yes";
  return `**File-disjoint:** ⚠️ no (overlapping: ${overlaps.map(codeSpan).join(", ")})`;
}

function isMergedWithoutRepair(task: SwarmWaveTask): boolean {
  return task.status === "merged" && task.repaired !== true;
}

function statusCell(task: SwarmWaveTask): string {
  const label = STATUS_LABELS[task.status];
  return task.repaired === true ? `${label} (repaired)` : label;
}

function taskCell(task: SwarmWaveTask): string {
  const id = codeSpan(task.id);
  const title = task.title == null ? "" : inlineText(task.title);
  return title === "" ? id : `${id} ${title}`;
}

function receiptCell(task: SwarmWaveTask): string {
  const receipt = task.receiptId?.trim() ?? "";
  return receipt === "" ? "—" : codeSpan(receipt);
}

function checksCell(task: SwarmWaveTask): string {
  const names = new Set((task.passedChecks ?? []).map((name) => name.trim()).filter((name) => name !== ""));
  if (names.size === 0) return "—";
  return [...names].sort(compareStrings).map(codeSpan).join(", ");
}

// Renders the sticky comment body for `wave`. Throws on unknown statuses or
// duplicate task ids.
export function renderSwarmWaveComment(wave: SwarmWave): string {
  const seen = new Set<string>();
  for (const task of wave.tasks) {
    if (!Object.hasOwn(STATUS_LABELS, task.status)) {
      throw new Error(`Unknown status for task ${task.id}: ${String(task.status)}`);
    }
    if (seen.has(task.id)) throw new Error(`Duplicate task id: ${task.id}`);
    seen.add(task.id);
  }

  const waveLabel = inlineText(String(wave.waveId));
  const tasks = [...wave.tasks].sort((a, b) => compareStrings(a.id, b.id));
  if (tasks.length === 0) {
    return `${SWARM_WAVE_MARKER}\n### Verified Swarm wave ${waveLabel}\n\nNo tasks in this wave.\n`;
  }

  const merged = tasks.filter((task) => task.status === "merged").length;
  const cleanMerges = tasks.filter(isMergedWithoutRepair).length;
  const lines = [
    SWARM_WAVE_MARKER,
    `### Verified Swarm wave ${waveLabel}: ${merged}/${tasks.length} merged`,
    "",
    disjointnessBadge(tasks),
    `**Merged without repair:** ${cleanMerges}/${tasks.length}`,
    "",
    "| Task | Status | Receipt | Passed checks |",
    "| --- | --- | --- | --- |",
    ...tasks.map(
      (task) => `| ${taskCell(task)} | ${statusCell(task)} | ${receiptCell(task)} | ${checksCell(task)} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
