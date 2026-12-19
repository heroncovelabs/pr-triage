// Markdown executive digest for a batch of completed Verified Swarm PR deliveries.
//
// The digest shows one summary table (PR count, accepted / merged-without-repair
// rate, total tests added and merge conflicts, with a badge when there are none)
// followed by a per-repository breakdown. Only the fields below are rendered and
// any model or provider name in a repository name is redacted, so the digest
// never names one. Output does not depend on delivery input order.

export interface SwarmPrDelivery {
  // Repository slug, e.g. "acme/widgets".
  repo: string;
  prNumber: number;
  // True when the PR was accepted and merged.
  merged: boolean;
  // True when the PR needed a repair round before it could merge.
  repaired?: boolean;
  // Number of tests the PR added.
  testsAdded?: number;
  // Number of merge conflicts hit while landing the PR.
  conflicts?: number;
}

interface Tally {
  prs: number;
  cleanMerges: number;
  testsAdded: number;
  conflicts: number;
}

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

// Wraps `text` in a code span whose fence is longer than any backtick run in it.
// Pipes are escaped because GitHub splits table cells on them even inside code.
function codeSpan(text: string): string {
  const clean = text.replace(MODEL_OR_PROVIDER, REDACTED).replace(/\|/g, "\\|");
  const longestRun = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = longestRun > 0 ? " " : "";
  return `${fence}${pad}${clean}${pad}${fence}`;
}

function normalizeRepo(repo: string): string {
  return repo.replace(/\s+/g, " ").trim();
}

function count(value: number | undefined, field: string, delivery: SwarmPrDelivery): number {
  const n = value ?? 0;
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid ${field} for ${delivery.repo}#${delivery.prNumber}: ${String(value)}`);
  }
  return n;
}

function isMergedWithoutRepair(delivery: SwarmPrDelivery): boolean {
  return delivery.merged && delivery.repaired !== true;
}

function emptyTally(): Tally {
  return { prs: 0, cleanMerges: 0, testsAdded: 0, conflicts: 0 };
}

function addTo(tally: Tally, delivery: SwarmPrDelivery): void {
  tally.prs += 1;
  if (isMergedWithoutRepair(delivery)) tally.cleanMerges += 1;
  tally.testsAdded += count(delivery.testsAdded, "testsAdded", delivery);
  tally.conflicts += count(delivery.conflicts, "conflicts", delivery);
}

// "3/4 (75.0%)", rounded half up to one decimal place.
function rate(part: number, whole: number): string {
  const tenths = Math.round((part * 1000) / whole);
  return `${part}/${whole} (${(tenths / 10).toFixed(1)}%)`;
}

function conflictsCell(conflicts: number): string {
  return conflicts === 0 ? "✅ 0" : `⚠️ ${conflicts}`;
}

// Renders the batch digest for `deliveries`. Throws on empty repo names,
// invalid PR numbers, negative or fractional counts and duplicate repo/PR pairs.
export function renderSwarmBatchDigest(deliveries: readonly SwarmPrDelivery[]): string {
  const total = emptyTally();
  const byRepo = new Map<string, Tally>();
  const seen = new Set<string>();
  for (const delivery of deliveries) {
    const repo = normalizeRepo(delivery.repo);
    if (repo === "") throw new Error(`Empty repo for PR #${delivery.prNumber}`);
    if (!Number.isInteger(delivery.prNumber) || delivery.prNumber <= 0) {
      throw new Error(`Invalid PR number for ${repo}: ${String(delivery.prNumber)}`);
    }
    const key = `${repo}#${delivery.prNumber}`;
    if (seen.has(key)) throw new Error(`Duplicate delivery: ${key}`);
    seen.add(key);

    addTo(total, delivery);
    const tally = byRepo.get(repo) ?? emptyTally();
    addTo(tally, delivery);
    byRepo.set(repo, tally);
  }

  const heading = "## Verified Swarm batch digest";
  if (total.prs === 0) return `${heading}\n\nNo PR deliveries in this batch.\n`;

  const repos = [...byRepo.entries()].sort(([a], [b]) => compareStrings(a, b));
  const lines = [
    heading,
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| PRs delivered | ${total.prs} |`,
    `| Repositories | ${repos.length} |`,
    `| Accepted / merged without repair | ${rate(total.cleanMerges, total.prs)} |`,
    `| Tests added | ${total.testsAdded} |`,
    `| Merge conflicts | ${conflictsCell(total.conflicts)} |`,
    "",
    "### Per-repo breakdown",
    "",
    "| Repo | PRs | Merged without repair | Tests added | Conflicts |",
    "| --- | --- | --- | --- | --- |",
    ...repos.map(
      ([repo, t]) =>
        `| ${codeSpan(repo)} | ${t.prs} | ${rate(t.cleanMerges, t.prs)} | ${t.testsAdded} | ${conflictsCell(t.conflicts)} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
