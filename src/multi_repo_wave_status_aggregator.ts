// Combines per-repo wave status records into one wave status summary.
//
// Each record reports the status of one task of the wave in one repository.
// The summary lists every repository (sorted by name) with its per-status task
// counts, completion count and derived state, followed by the same figures for
// the whole wave. Output does not depend on record input order.

export const WAVE_TASK_STATUSES = ["completed", "failed", "in_progress", "pending", "skipped"] as const;

export type WaveTaskStatus = (typeof WAVE_TASK_STATUSES)[number];

// "complete" means every task completed or was skipped; "failed" wins over
// everything else; "empty" means no tasks were reported.
export type WaveState = "complete" | "failed" | "in_progress" | "pending" | "empty";

export interface RepoWaveStatusRecord {
  repo: string;
  taskId: string;
  status: WaveTaskStatus;
}

export type WaveStatusCounts = Record<WaveTaskStatus, number>;

export interface WaveCompletion {
  total: number;
  completed: number;
  // Whole-number percentage of tasks completed, rounded down; 0 when there are no tasks.
  percentComplete: number;
  counts: WaveStatusCounts;
  state: WaveState;
}

export interface RepoWaveSummary extends WaveCompletion {
  repo: string;
}

export interface OverallWaveSummary extends WaveCompletion {
  repoCount: number;
  completeRepoCount: number;
}

export interface MultiRepoWaveStatusSummary {
  repos: RepoWaveSummary[];
  overall: OverallWaveSummary;
}

export interface MultiRepoWaveStatusAggregatorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: { records: readonly RepoWaveStatusRecord[] }): MultiRepoWaveStatusSummary;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function emptyCounts(): WaveStatusCounts {
  return { completed: 0, failed: 0, in_progress: 0, pending: 0, skipped: 0 };
}

function deriveState(counts: WaveStatusCounts, total: number): WaveState {
  if (total === 0) return "empty";
  if (counts.failed > 0) return "failed";
  if (counts.completed + counts.skipped === total) return "complete";
  if (counts.pending === total) return "pending";
  return "in_progress";
}

function summarize(counts: WaveStatusCounts): WaveCompletion {
  const total = WAVE_TASK_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  const completed = counts.completed;
  return {
    total,
    completed,
    percentComplete: total === 0 ? 0 : Math.floor((completed * 100) / total),
    counts,
    state: deriveState(counts, total),
  };
}

function isWaveTaskStatus(value: unknown): value is WaveTaskStatus {
  return typeof value === "string" && (WAVE_TASK_STATUSES as readonly string[]).includes(value);
}

// Aggregates `records` into per-repo and overall completion figures. Repo names
// and task ids are trimmed. Throws on blank repo names or task ids, unknown
// statuses, or a task id reported twice for the same repo.
export function aggregateMultiRepoWaveStatus(records: readonly RepoWaveStatusRecord[]): MultiRepoWaveStatusSummary {
  const byRepo = new Map<string, { counts: WaveStatusCounts; taskIds: Set<string> }>();
  for (const record of records) {
    const repo = typeof record.repo === "string" ? record.repo.trim() : "";
    const taskId = typeof record.taskId === "string" ? record.taskId.trim() : "";
    if (repo === "") throw new Error("Record has a blank repo name");
    if (taskId === "") throw new Error(`Record in repo ${repo} has a blank task id`);
    if (!isWaveTaskStatus(record.status)) {
      throw new Error(`Unknown status for task ${taskId} in repo ${repo}: ${String(record.status)}`);
    }

    const entry = byRepo.get(repo) ?? { counts: emptyCounts(), taskIds: new Set<string>() };
    if (entry.taskIds.has(taskId)) throw new Error(`Duplicate task ${taskId} in repo ${repo}`);
    entry.taskIds.add(taskId);
    entry.counts[record.status] += 1;
    byRepo.set(repo, entry);
  }

  const repos = [...byRepo.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([repo, { counts }]): RepoWaveSummary => ({ repo, ...summarize(counts) }));

  const overallCounts = emptyCounts();
  for (const summary of repos) {
    for (const status of WAVE_TASK_STATUSES) overallCounts[status] += summary.counts[status];
  }

  return {
    repos,
    overall: {
      repoCount: repos.length,
      completeRepoCount: repos.filter((summary) => summary.state === "complete").length,
      ...summarize(overallCounts),
    },
  };
}

// Describes the aggregator as a callable tool with a JSON Schema for its input.
export function buildMultiRepoWaveStatusAggregatorTool(): MultiRepoWaveStatusAggregatorTool {
  return {
    name: "multi_repo_wave_status_aggregator",
    description:
      "Aggregates per-repo wave task status records into a deterministic combined wave status summary " +
      "with per-repo and overall completion counts.",
    inputSchema: {
      type: "object",
      properties: {
        records: {
          type: "array",
          items: {
            type: "object",
            properties: {
              repo: { type: "string", minLength: 1 },
              taskId: { type: "string", minLength: 1 },
              status: { type: "string", enum: [...WAVE_TASK_STATUSES] },
            },
            required: ["repo", "taskId", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["records"],
      additionalProperties: false,
    },
    run(input) {
      if (input === null || typeof input !== "object" || !Array.isArray(input.records)) {
        throw new Error("Input must be an object with a records array");
      }
      return aggregateMultiRepoWaveStatus(input.records);
    },
  };
}
