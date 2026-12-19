import { describe, expect, it } from "vitest";
import {
  renderSwarmWaveComment,
  SWARM_WAVE_MARKER,
  type SwarmWave,
  type SwarmWaveTask,
} from "../src/swarm_wave_summary_comment.js";

function task(overrides: Partial<SwarmWaveTask> = {}): SwarmWaveTask {
  return {
    id: "task-a",
    status: "merged",
    receiptId: "rcpt-001",
    passedChecks: ["lint", "unit"],
    files: ["src/a.ts"],
    ...overrides,
  };
}

function tableRows(body: string): string[] {
  return body.split("\n").filter((line) => line.startsWith("| `"));
}

describe("renderSwarmWaveComment", () => {
  it("renders the full comment for a clean wave", () => {
    const wave: SwarmWave = {
      waveId: 2,
      tasks: [
        task({ id: "task-b", title: "Add parser", receiptId: "rcpt-002", passedChecks: ["unit", "build"], files: ["src/b.ts"] }),
        task({ id: "task-a", title: "Add lexer" }),
      ],
    };
    expect(renderSwarmWaveComment(wave)).toBe(
      [
        SWARM_WAVE_MARKER,
        "### Verified Swarm wave 2: 2/2 merged",
        "",
        "**File-disjoint:** ✅ yes",
        "**Merged without repair:** 2/2",
        "",
        "| Task | Status | Receipt | Passed checks |",
        "| --- | --- | --- | --- |",
        "| `task-a` Add lexer | ✅ merged | `rcpt-001` | `lint`, `unit` |",
        "| `task-b` Add parser | ✅ merged | `rcpt-002` | `build`, `unit` |",
        "",
      ].join("\n"),
    );
  });

  it("starts with the sticky marker", () => {
    const body = renderSwarmWaveComment({ waveId: "w1", tasks: [task()] });
    expect(body.startsWith(`${SWARM_WAVE_MARKER}\n`)).toBe(true);
  });

  it("labels every status and marks repaired tasks", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [
        task({ id: "a", status: "merged" }),
        task({ id: "b", status: "merged", repaired: true }),
        task({ id: "c", status: "verified" }),
        task({ id: "d", status: "failed" }),
        task({ id: "e", status: "pending" }),
        task({ id: "f", status: "skipped" }),
      ],
    });
    const statuses = tableRows(body).map((row) => row.split(" | ")[1]);
    expect(statuses).toEqual([
      "✅ merged",
      "✅ merged (repaired)",
      "☑️ verified",
      "❌ failed",
      "⏳ pending",
      "⏭️ skipped",
    ]);
  });

  it("tallies only merged tasks that needed no repair", () => {
    const body = renderSwarmWaveComment({
      waveId: 3,
      tasks: [
        task({ id: "a", status: "merged" }),
        task({ id: "b", status: "merged", repaired: true }),
        task({ id: "c", status: "verified" }),
        task({ id: "d", status: "failed", repaired: false }),
      ],
    });
    expect(body).toContain("### Verified Swarm wave 3: 2/4 merged");
    expect(body).toContain("**Merged without repair:** 1/4");
  });

  it("flags overlapping files with a sorted, normalized list", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [
        task({ id: "a", files: ["src/z.ts", "./src/shared.ts", "README.md"] }),
        task({ id: "b", files: ["src\\shared.ts", "src/b.ts"] }),
        task({ id: "c", files: ["src//z.ts"] }),
      ],
    });
    expect(body).toContain("**File-disjoint:** ⚠️ no (overlapping: `src/shared.ts`, `src/z.ts`)");
  });

  it("does not count a task listing the same file twice as an overlap", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [task({ id: "a", files: ["src/a.ts", "./src/a.ts", "  "] }), task({ id: "b", files: [] })],
    });
    expect(body).toContain("**File-disjoint:** ✅ yes");
  });

  it("treats tasks without file lists as disjoint", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [task({ id: "a", files: undefined }), task({ id: "b", files: undefined })],
    });
    expect(body).toContain("**File-disjoint:** ✅ yes");
  });

  it("shows placeholders for missing receipts and checks", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [
        task({ id: "a", status: "pending", receiptId: null, passedChecks: [] }),
        task({ id: "b", status: "pending", receiptId: "   ", passedChecks: undefined }),
        task({ id: "c", status: "pending", receiptId: undefined, passedChecks: [" ", ""] }),
      ],
    });
    expect(tableRows(body)).toEqual([
      "| `a` | ⏳ pending | — | — |",
      "| `b` | ⏳ pending | — | — |",
      "| `c` | ⏳ pending | — | — |",
    ]);
  });

  it("dedupes and sorts passed checks", () => {
    const body = renderSwarmWaveComment({
      waveId: 1,
      tasks: [task({ id: "a", passedChecks: ["unit", "build", " unit ", "lint"] })],
    });
    expect(tableRows(body)[0]).toBe("| `a` | ✅ merged | `rcpt-001` | `build`, `lint`, `unit` |");
  });

  it("renders an empty wave", () => {
    expect(renderSwarmWaveComment({ waveId: 7, tasks: [] })).toBe(
      `${SWARM_WAVE_MARKER}\n### Verified Swarm wave 7\n\nNo tasks in this wave.\n`,
    );
  });

  it("is independent of task and check input order", () => {
    const tasks = [
      task({ id: "c", passedChecks: ["x", "a"], files: ["one.ts"] }),
      task({ id: "a", passedChecks: ["m"], files: ["one.ts"] }),
      task({ id: "b", status: "failed", files: ["two.ts"] }),
    ];
    const reversed = [...tasks].reverse().map((t) => ({ ...t, passedChecks: [...(t.passedChecks ?? [])].reverse() }));
    expect(renderSwarmWaveComment({ waveId: 1, tasks })).toBe(renderSwarmWaveComment({ waveId: 1, tasks: reversed }));
  });

  it("never names a model or provider", () => {
    const body = renderSwarmWaveComment({
      waveId: "Claude wave",
      tasks: [
        task({
          id: "gpt-4o-task",
          title: "Fix via OpenAI and anthropic, then Gemini-1.5-pro",
          receiptId: "claude-3.5-sonnet-rcpt",
          passedChecks: ["llama-eval", "unit"],
        }),
        // Fields outside the input type must not leak into the comment either.
        { ...task({ id: "b" }), model: "mistral-large", provider: "deepseek" } as SwarmWaveTask,
      ],
    });
    expect(body).not.toMatch(/claude|gpt|openai|anthropic|gemini|llama|mistral|deepseek/i);
    expect(body).toContain("[redacted]");
    expect(body).toContain("`unit`");
  });

  it("does not redact words that merely contain a model name", () => {
    const body = renderSwarmWaveComment({ waveId: 1, tasks: [task({ id: "a", title: "Rename gptables helper" })] });
    expect(body).toContain("Rename gptables helper");
  });

  it("escapes HTML, pipes and backticks in free text", () => {
    const body = renderSwarmWaveComment({
      waveId: "<b>1</b>",
      tasks: [
        task({
          id: "a|b",
          title: `<!-- verified-swarm-wave:v1 --> x | y`,
          receiptId: "r`1",
          passedChecks: ["c|d"],
        }),
      ],
    });
    expect(body.split(SWARM_WAVE_MARKER)).toHaveLength(2);
    expect(body).toContain("### Verified Swarm wave &lt;b&gt;1&lt;/b&gt;: 1/1 merged");
    expect(tableRows(body)).toEqual([
      "| `a\\|b` &lt;!-- verified-swarm-wave:v1 --&gt; x \\| y | ✅ merged | `` r`1 `` | `c\\|d` |",
    ]);
  });

  it("collapses whitespace in titles", () => {
    const body = renderSwarmWaveComment({ waveId: 1, tasks: [task({ id: "a", title: "  multi\n line\ttitle " })] });
    expect(tableRows(body)[0]).toBe("| `a` multi line title | ✅ merged | `rcpt-001` | `lint`, `unit` |");
  });

  it("throws on duplicate task ids", () => {
    expect(() => renderSwarmWaveComment({ waveId: 1, tasks: [task({ id: "a" }), task({ id: "a" })] })).toThrow(
      "Duplicate task id: a",
    );
  });

  it("throws on unknown statuses", () => {
    const bad = task({ id: "a", status: "toString" as SwarmWaveTask["status"] });
    expect(() => renderSwarmWaveComment({ waveId: 1, tasks: [bad] })).toThrow("Unknown status for task a: toString");
  });

  it("does not mutate its input", () => {
    const tasks = [task({ id: "b", passedChecks: ["z", "a"] }), task({ id: "a" })];
    const snapshot = JSON.parse(JSON.stringify(tasks));
    renderSwarmWaveComment({ waveId: 1, tasks });
    expect(tasks).toEqual(snapshot);
  });
});
