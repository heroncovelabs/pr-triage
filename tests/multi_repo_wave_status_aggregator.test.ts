import { describe, expect, it } from "vitest";
import {
  aggregateMultiRepoWaveStatus,
  buildMultiRepoWaveStatusAggregatorTool,
  type RepoWaveStatusRecord,
} from "../src/multi_repo_wave_status_aggregator.js";

function record(repo: string, taskId: string, status: RepoWaveStatusRecord["status"]): RepoWaveStatusRecord {
  return { repo, taskId, status };
}

const MIXED: RepoWaveStatusRecord[] = [
  record("org/web", "t1", "completed"),
  record("org/api", "t1", "completed"),
  record("org/web", "t2", "in_progress"),
  record("org/api", "t2", "skipped"),
  record("org/cli", "t1", "pending"),
  record("org/web", "t3", "completed"),
  record("org/cli", "t2", "failed"),
];

describe("aggregateMultiRepoWaveStatus", () => {
  it("summarizes each repo sorted by name with counts, completion and state", () => {
    const summary = aggregateMultiRepoWaveStatus(MIXED);
    expect(summary.repos).toEqual([
      {
        repo: "org/api",
        total: 2,
        completed: 1,
        percentComplete: 50,
        counts: { completed: 1, failed: 0, in_progress: 0, pending: 0, skipped: 1 },
        state: "complete",
      },
      {
        repo: "org/cli",
        total: 2,
        completed: 0,
        percentComplete: 0,
        counts: { completed: 0, failed: 1, in_progress: 0, pending: 1, skipped: 0 },
        state: "failed",
      },
      {
        repo: "org/web",
        total: 3,
        completed: 2,
        percentComplete: 66,
        counts: { completed: 2, failed: 0, in_progress: 1, pending: 0, skipped: 0 },
        state: "in_progress",
      },
    ]);
  });

  it("totals all repos into the overall summary", () => {
    expect(aggregateMultiRepoWaveStatus(MIXED).overall).toEqual({
      repoCount: 3,
      completeRepoCount: 1,
      total: 7,
      completed: 3,
      percentComplete: 42,
      counts: { completed: 3, failed: 1, in_progress: 1, pending: 1, skipped: 1 },
      state: "failed",
    });
  });

  it("reports a fully completed wave as complete at 100 percent", () => {
    const summary = aggregateMultiRepoWaveStatus([record("a", "t1", "completed"), record("b", "t1", "completed")]);
    expect(summary.overall).toMatchObject({ completed: 2, total: 2, percentComplete: 100, state: "complete" });
    expect(summary.overall.completeRepoCount).toBe(2);
  });

  it("derives pending only when every task is pending", () => {
    expect(aggregateMultiRepoWaveStatus([record("a", "t1", "pending")]).overall.state).toBe("pending");
    const mixed = aggregateMultiRepoWaveStatus([record("a", "t1", "pending"), record("a", "t2", "completed")]);
    expect(mixed.overall.state).toBe("in_progress");
  });

  it("returns an empty summary for no records", () => {
    expect(aggregateMultiRepoWaveStatus([])).toEqual({
      repos: [],
      overall: {
        repoCount: 0,
        completeRepoCount: 0,
        total: 0,
        completed: 0,
        percentComplete: 0,
        counts: { completed: 0, failed: 0, in_progress: 0, pending: 0, skipped: 0 },
        state: "empty",
      },
    });
  });

  it("does not depend on record input order", () => {
    const forward = aggregateMultiRepoWaveStatus(MIXED);
    const reversed = aggregateMultiRepoWaveStatus([...MIXED].reverse());
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("trims repo names and task ids before grouping", () => {
    const summary = aggregateMultiRepoWaveStatus([record(" org/web ", "t1", "completed"), record("org/web", " t2", "failed")]);
    expect(summary.repos.map((repo) => repo.repo)).toEqual(["org/web"]);
    expect(summary.repos[0].total).toBe(2);
  });

  it("allows the same task id in different repos", () => {
    const summary = aggregateMultiRepoWaveStatus([record("a", "t1", "completed"), record("b", "t1", "failed")]);
    expect(summary.overall.total).toBe(2);
  });

  it("does not mutate its input", () => {
    const input = MIXED.map((entry) => ({ ...entry }));
    aggregateMultiRepoWaveStatus(input);
    expect(input).toEqual(MIXED);
  });

  it("rejects duplicate task ids within a repo", () => {
    expect(() => aggregateMultiRepoWaveStatus([record("a", "t1", "completed"), record("a", " t1 ", "failed")])).toThrow(
      "Duplicate task t1 in repo a",
    );
  });

  it("rejects blank repo names and task ids", () => {
    expect(() => aggregateMultiRepoWaveStatus([record("  ", "t1", "completed")])).toThrow("blank repo name");
    expect(() => aggregateMultiRepoWaveStatus([record("a", "", "completed")])).toThrow("blank task id");
  });

  it("rejects unknown statuses", () => {
    const bad = { repo: "a", taskId: "t1", status: "done" } as unknown as RepoWaveStatusRecord;
    expect(() => aggregateMultiRepoWaveStatus([bad])).toThrow("Unknown status for task t1 in repo a: done");
  });
});

describe("buildMultiRepoWaveStatusAggregatorTool", () => {
  it("describes the tool with a JSON Schema for its input", () => {
    const tool = buildMultiRepoWaveStatusAggregatorTool();
    expect(tool.name).toBe("multi_repo_wave_status_aggregator");
    expect(tool.description).toContain("per-repo and overall completion counts");
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      required: ["records"],
      properties: {
        records: {
          type: "array",
          items: {
            required: ["repo", "taskId", "status"],
            properties: { status: { enum: ["completed", "failed", "in_progress", "pending", "skipped"] } },
          },
        },
      },
    });
  });

  it("runs the aggregator on its input records", () => {
    const tool = buildMultiRepoWaveStatusAggregatorTool();
    expect(tool.run({ records: MIXED })).toEqual(aggregateMultiRepoWaveStatus(MIXED));
  });

  it("rejects input without a records array", () => {
    const tool = buildMultiRepoWaveStatusAggregatorTool();
    expect(() => tool.run({} as unknown as { records: RepoWaveStatusRecord[] })).toThrow("records array");
    expect(() => tool.run(null as unknown as { records: RepoWaveStatusRecord[] })).toThrow("records array");
  });
});
