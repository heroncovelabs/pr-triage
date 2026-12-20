import { describe, expect, it } from "vitest";
import {
  DEFAULT_CORE_MODULES,
  buildRevertRiskScorerTool,
  scoreRevertRisk,
  type RevertRecord,
  type RevertRiskScorerInput,
} from "../src/revert_risk_scorer.js";

function manyFiles(count: number, dir = "src/feature"): string[] {
  return Array.from({ length: count }, (_, i) => `${dir}/file${String(i).padStart(3, "0")}.ts`);
}

describe("scoreRevertRisk", () => {
  it("scores a small, isolated PR with no history as low risk", () => {
    const result = scoreRevertRisk({ files: ["src/feature/a.ts", "README.md"] }, []);
    expect(result).toEqual({
      score: 0,
      tier: "low",
      files: ["README.md", "src/feature/a.ts"],
      coreModulesTouched: [],
      matchingReverts: [],
      previouslyRevertedFiles: [],
      factors: [],
    });
  });

  it("treats an empty PR and omitted history as zero risk", () => {
    const result = scoreRevertRisk({ files: [] });
    expect(result.score).toBe(0);
    expect(result.tier).toBe("low");
    expect(result.files).toEqual([]);
  });

  it.each([
    [3, 0],
    [4, 10],
    [10, 10],
    [11, 20],
    [25, 20],
    [26, 30],
    [50, 30],
    [51, 40],
    [200, 40],
  ])("awards breadth points at step boundaries (%i files -> %i points)", (count, points) => {
    const result = scoreRevertRisk({ files: manyFiles(count) }, []);
    expect(result.score).toBe(points);
    const breadth = result.factors.find((factor) => factor.id === "breadth");
    expect(breadth?.points ?? 0).toBe(points);
  });

  it("describes breadth by its changed-file count", () => {
    const result = scoreRevertRisk({ files: manyFiles(4) }, []);
    expect(result.factors).toEqual([{ id: "breadth", points: 10, detail: "4 changed files" }]);
  });

  it("normalises, deduplicates and sorts paths before counting breadth", () => {
    const result = scoreRevertRisk(
      { files: ["./src/b.ts", "src\\b.ts", " src/a.ts ", "src/a.ts", "src/c.ts", "src/d.ts"] },
      [],
    );
    expect(result.files).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]);
    expect(result.factors).toEqual([{ id: "breadth", points: 10, detail: "4 changed files" }]);
  });

  it("adds points per touched default core module, capped at 30", () => {
    const one = scoreRevertRisk({ files: ["src/core/engine.ts"] }, []);
    expect(one.coreModulesTouched).toEqual(["src/core/"]);
    expect(one.factors).toEqual([{ id: "core", points: 15, detail: "touches 1 core module: src/core/" }]);
    expect(one.tier).toBe("low");

    const three = scoreRevertRisk(
      { files: ["src/core/a.ts", "src/core/b.ts", "src/kernel/k.ts", "lib/core/x.js"] },
      [],
    );
    expect(three.coreModulesTouched).toEqual(["lib/core/", "src/core/", "src/kernel/"]);
    expect(three.factors.find((factor) => factor.id === "core")?.points).toBe(30);
    expect(three.score).toBe(40);
    expect(three.tier).toBe("medium");
  });

  it("does not treat lookalike directories as core modules", () => {
    const result = scoreRevertRisk({ files: ["src/core_utils/a.ts", "src/corelib.ts"] }, []);
    expect(result.coreModulesTouched).toEqual([]);
  });

  it("honours custom core modules as directory prefixes or exact paths", () => {
    const result = scoreRevertRisk(
      { files: ["src/index.ts", "packages/api/server.ts", "packages/api-client/x.ts"] },
      [],
      { coreModules: ["./src/index.ts", "packages/api", "  "] },
    );
    expect(result.coreModulesTouched).toEqual(["packages/api", "src/index.ts"]);
    expect(result.factors).toEqual([
      { id: "core", points: 30, detail: "touches 2 core modules: packages/api, src/index.ts" },
    ]);
  });

  it("disables core scoring when an empty core module list is configured", () => {
    const result = scoreRevertRisk({ files: ["src/core/engine.ts"] }, [], { coreModules: [] });
    expect(result.coreModulesTouched).toEqual([]);
    expect(result.score).toBe(0);
  });

  it("exposes the default core modules", () => {
    expect(DEFAULT_CORE_MODULES).toContain("src/core/");
  });

  it("counts prior reverts that overlap the PR's files", () => {
    const history: RevertRecord[] = [
      { id: "pr-12", files: ["src/feature/a.ts", "docs/x.md"] },
      { id: "pr-7", files: ["./src/feature/a.ts", "src/feature/b.ts"] },
      { id: "pr-3", files: ["src/unrelated.ts"] },
    ];
    const result = scoreRevertRisk({ files: ["src/feature/a.ts", "src/feature/b.ts"] }, history);
    expect(result.matchingReverts).toEqual(["pr-12", "pr-7"]);
    expect(result.previouslyRevertedFiles).toEqual(["src/feature/a.ts", "src/feature/b.ts"]);
    expect(result.factors).toEqual([
      { id: "history", points: 20, detail: "2 files previously reverted in 2 changes" },
    ]);
    expect(result.tier).toBe("medium");
  });

  it("caps history points at 30 and merges duplicate revert ids", () => {
    const history: RevertRecord[] = ["r1", "r2", "r3", "r4", "r4"].map((id) => ({ id, files: ["src/a.ts"] }));
    const result = scoreRevertRisk({ files: ["src/a.ts"] }, history);
    expect(result.matchingReverts).toEqual(["r1", "r2", "r3", "r4"]);
    expect(result.factors).toEqual([
      { id: "history", points: 30, detail: "1 file previously reverted in 4 changes" },
    ]);
  });

  it("ignores history with no overlapping files", () => {
    const result = scoreRevertRisk({ files: ["src/a.ts"] }, [{ id: "r1", files: ["src/b.ts"] }, { id: "r2", files: [] }]);
    expect(result.matchingReverts).toEqual([]);
    expect(result.factors).toEqual([]);
  });

  it("combines all factors in a fixed order and maps to the right tier", () => {
    const files = [...manyFiles(30), "src/core/a.ts", "src/kernel/b.ts"];
    const history: RevertRecord[] = [
      { id: "r1", files: ["src/core/a.ts"] },
      { id: "r2", files: ["src/kernel/b.ts"] },
    ];
    const result = scoreRevertRisk({ files }, history);
    expect(result.factors.map((factor) => [factor.id, factor.points])).toEqual([
      ["breadth", 30],
      ["core", 30],
      ["history", 20],
    ]);
    expect(result.score).toBe(80);
    expect(result.tier).toBe("critical");
  });

  it("clamps the score at 100", () => {
    const files = [...manyFiles(60), "src/core/a.ts", "src/kernel/b.ts"];
    const history: RevertRecord[] = ["r1", "r2", "r3"].map((id) => ({ id, files: ["src/core/a.ts"] }));
    const result = scoreRevertRisk({ files }, history);
    expect(result.score).toBe(100);
    expect(result.tier).toBe("critical");
  });

  it.each([
    [{ files: manyFiles(11) }, [], 20, "medium"],
    [{ files: [...manyFiles(11), "src/core/a.ts"] }, [], 35, "medium"],
    [{ files: [...manyFiles(26), "src/core/a.ts"] }, [], 45, "high"],
    [{ files: [...manyFiles(26), "src/core/a.ts"] }, [{ id: "r", files: ["src/core/a.ts"] }], 55, "high"],
    [{ files: [...manyFiles(50), "src/core/a.ts", "src/shared/b.ts"] }, [], 70, "critical"],
  ])("maps scores to tiers at boundaries (%#)", (pullRequest, history, score, tier) => {
    const result = scoreRevertRisk(pullRequest, history as RevertRecord[]);
    expect(result.score).toBe(score);
    expect(result.tier).toBe(tier);
  });

  it("is deterministic regardless of input order", () => {
    const files = ["src/core/z.ts", "src/a.ts", "src/kernel/m.ts", "docs/b.md", "src/c.ts"];
    const history: RevertRecord[] = [
      { id: "b", files: ["src/a.ts"] },
      { id: "a", files: ["src/core/z.ts"] },
    ];
    const forward = scoreRevertRisk({ files }, history);
    const reversed = scoreRevertRisk({ files: [...files].reverse() }, [...history].reverse());
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("does not mutate its inputs", () => {
    const pullRequest = { files: ["src/b.ts", "src/a.ts"] };
    const history: RevertRecord[] = [{ id: "r", files: ["src/b.ts"] }];
    const snapshot = JSON.stringify({ pullRequest, history });
    scoreRevertRisk(pullRequest, history);
    expect(JSON.stringify({ pullRequest, history })).toBe(snapshot);
  });

  it("rejects empty or non-string paths and non-array file lists", () => {
    expect(() => scoreRevertRisk({ files: ["  "] }, [])).toThrow("pull request: file path is empty");
    expect(() => scoreRevertRisk({ files: [42 as unknown as string] }, [])).toThrow("must be strings");
    expect(() => scoreRevertRisk({ files: "src/a.ts" as unknown as string[] }, [])).toThrow("must be an array");
    expect(() => scoreRevertRisk({ files: ["src/a.ts"] }, [{ id: "r9", files: [""] }])).toThrow(
      "revert record r9: file path is empty",
    );
  });
});

describe("buildRevertRiskScorerTool", () => {
  it("describes itself with a name, description and input schema", () => {
    const tool = buildRevertRiskScorerTool();
    expect(tool.name).toBe("revert_risk_scorer");
    expect(tool.description).toMatch(/revert risk/);
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["pullRequest"] });
  });

  it("runs the scorer with the same result as scoreRevertRisk", () => {
    const input: RevertRiskScorerInput = {
      pullRequest: { files: ["src/core/a.ts", ...manyFiles(5)] },
      history: [{ id: "r1", files: ["src/core/a.ts"] }],
    };
    const tool = buildRevertRiskScorerTool();
    expect(tool.run(input)).toEqual(scoreRevertRisk(input.pullRequest, input.history));
  });

  it("defaults missing history to empty and applies configured core modules", () => {
    const tool = buildRevertRiskScorerTool({ coreModules: ["app/"] });
    const result = tool.run({ pullRequest: { files: ["app/main.ts", "src/core/a.ts"] } });
    expect(result.coreModulesTouched).toEqual(["app/"]);
    expect(result.matchingReverts).toEqual([]);
    expect(result.score).toBe(15);
  });

  it("rejects input without a pull request", () => {
    const tool = buildRevertRiskScorerTool();
    expect(() => tool.run(null as unknown as RevertRiskScorerInput)).toThrow("pullRequest is required");
    expect(() => tool.run({} as RevertRiskScorerInput)).toThrow("pullRequest is required");
  });
});
