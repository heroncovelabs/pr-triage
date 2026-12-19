import { describe, expect, it } from "vitest";
import {
  buildWeeklyCiHealth,
  formatDuration,
  rankFlakyTests,
  renderWeeklyCiHealthJson,
  renderWeeklyCiHealthMarkdown,
  type CiRun,
} from "../src/weekly_ci_health_md.js";

const WEEK_START = Date.UTC(2026, 11, 14); // Monday 2026-12-14
const MINUTE = 60_000;
const at = (minutes: number): number => WEEK_START + minutes * MINUTE;

function sampleRuns(): CiRun[] {
  return [
    {
      id: "m1",
      branch: "main",
      status: "passed",
      finishedAt: at(0),
      tests: [
        { name: "api > retries", outcome: "flaky" },
        { name: "ui > renders", outcome: "passed" },
      ],
    },
    {
      id: "m2",
      branch: "main",
      status: "failed",
      finishedAt: at(10),
      tests: [
        { name: "api > retries", outcome: "flaky" },
        { name: "ui > renders", outcome: "failed" },
      ],
    },
    {
      id: "m3",
      branch: "main",
      status: "failed",
      finishedAt: at(20),
      tests: [{ name: "ui > renders", outcome: "flaky" }],
    },
    { id: "m4", branch: "main", status: "passed", finishedAt: at(40) },
    { id: "f1", branch: "feat", status: "passed", finishedAt: at(5) },
    { id: "f2", branch: "feat", status: "passed", finishedAt: at(15) },
    { id: "f3", branch: "feat", status: "failed", finishedAt: at(25) },
  ];
}

describe("buildWeeklyCiHealth", () => {
  it("computes regression rate, mean time to green and top flaky tests", () => {
    const digest = buildWeeklyCiHealth(sampleRuns());
    expect(digest).toEqual({
      weekStart: null,
      weekEnd: null,
      totalRuns: 7,
      failedRuns: 3,
      topFlakyTests: [
        { name: "api > retries", flakyRuns: 2, totalRuns: 2, flakeRate: 1 },
        { name: "ui > renders", flakyRuns: 1, totalRuns: 3, flakeRate: 1 / 3 },
      ],
      // main: m1->m2 (regression), feat: f1->f2, f2->f3 (regression)
      regressions: 2,
      runsAfterGreen: 3,
      regressionRate: 2 / 3,
      recoveries: 1,
      openRedStreaks: 1,
      meanTimeToGreenMs: 30 * MINUTE,
    });
  });

  it("orders runs per branch by finishedAt regardless of input order", () => {
    const shuffled = [...sampleRuns()].reverse();
    expect(buildWeeklyCiHealth(shuffled)).toEqual(buildWeeklyCiHealth(sampleRuns()));
  });

  it("averages several recoveries and counts a leading red streak", () => {
    const digest = buildWeeklyCiHealth([
      { id: "a", branch: "main", status: "failed", finishedAt: at(0) },
      { id: "b", branch: "main", status: "passed", finishedAt: at(10) },
      { id: "c", branch: "main", status: "failed", finishedAt: at(20) },
      { id: "d", branch: "main", status: "passed", finishedAt: at(50) },
    ]);
    expect(digest.recoveries).toBe(2);
    expect(digest.openRedStreaks).toBe(0);
    expect(digest.meanTimeToGreenMs).toBe(20 * MINUTE);
    expect(digest.regressions).toBe(1);
    expect(digest.runsAfterGreen).toBe(1);
  });

  it("filters runs to the seven-day window when weekStart is given", () => {
    const runs: CiRun[] = [
      { id: "before", branch: "main", status: "failed", finishedAt: WEEK_START - 1 },
      { id: "start", branch: "main", status: "passed", finishedAt: WEEK_START },
      { id: "end", branch: "main", status: "failed", finishedAt: WEEK_START + 7 * 24 * 60 * MINUTE },
    ];
    const digest = buildWeeklyCiHealth(runs, { weekStart: WEEK_START });
    expect(digest.weekStart).toBe("2026-12-14T00:00:00.000Z");
    expect(digest.weekEnd).toBe("2026-12-21T00:00:00.000Z");
    expect(digest.totalRuns).toBe(1);
    expect(digest.recoveries).toBe(0);
  });

  it("returns zeroed metrics for no runs", () => {
    const digest = buildWeeklyCiHealth([]);
    expect(digest.totalRuns).toBe(0);
    expect(digest.regressionRate).toBe(0);
    expect(digest.meanTimeToGreenMs).toBeNull();
    expect(digest.topFlakyTests).toEqual([]);
  });

  it("does not mutate its input", () => {
    const runs = sampleRuns().reverse();
    const snapshot = JSON.parse(JSON.stringify(runs));
    buildWeeklyCiHealth(runs);
    expect(runs).toEqual(snapshot);
  });

  it("rejects invalid input", () => {
    const run: CiRun = { id: "x", branch: "main", status: "passed", finishedAt: 0 };
    expect(() => buildWeeklyCiHealth([run, { ...run }])).toThrow(/Duplicate run "x"/);
    expect(() => buildWeeklyCiHealth([{ ...run, id: "" }])).toThrow(TypeError);
    expect(() =>
      buildWeeklyCiHealth([{ ...run, status: "cancelled" as CiRun["status"] }]),
    ).toThrow(/Invalid status/);
    expect(() => buildWeeklyCiHealth([{ ...run, finishedAt: Number.NaN }])).toThrow(RangeError);
    expect(() =>
      buildWeeklyCiHealth([
        { ...run, tests: [{ name: "t", outcome: "skipped" as "passed" }] },
      ]),
    ).toThrow(/Invalid outcome/);
    expect(() => buildWeeklyCiHealth([], { weekStart: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
  });
});

describe("rankFlakyTests", () => {
  it("breaks ties by flake rate then name and honours topN", () => {
    const runs: CiRun[] = [
      {
        id: "1",
        branch: "main",
        status: "passed",
        finishedAt: 0,
        tests: [
          { name: "b", outcome: "flaky" },
          { name: "a", outcome: "flaky" },
          { name: "c", outcome: "flaky" },
          { name: "steady", outcome: "passed" },
        ],
      },
      {
        id: "2",
        branch: "main",
        status: "passed",
        finishedAt: 1,
        tests: [{ name: "c", outcome: "passed" }],
      },
    ];
    expect(rankFlakyTests(runs).map((t) => t.name)).toEqual(["a", "b", "c"]);
    expect(rankFlakyTests(runs, 2).map((t) => t.name)).toEqual(["a", "b"]);
    expect(rankFlakyTests(runs, 0)).toEqual([]);
  });

  it("counts a test reported twice in one run once", () => {
    const runs: CiRun[] = [
      {
        id: "1",
        branch: "main",
        status: "passed",
        finishedAt: 0,
        tests: [
          { name: "dup", outcome: "passed" },
          { name: "dup", outcome: "flaky" },
        ],
      },
    ];
    expect(rankFlakyTests(runs)).toEqual([
      { name: "dup", flakyRuns: 1, totalRuns: 1, flakeRate: 1 },
    ]);
  });
});

describe("formatDuration", () => {
  it("shows the two most significant units", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(65 * MINUTE)).toBe("1h 5m");
    expect(formatDuration(60 * MINUTE + 30_000)).toBe("1h");
    expect(formatDuration(26 * 60 * MINUTE + 61_000)).toBe("1d 2h");
  });
});

describe("renderWeeklyCiHealthMarkdown", () => {
  it("renders the digest with a flaky test table", () => {
    const markdown = renderWeeklyCiHealthMarkdown(sampleRuns(), { weekStart: WEEK_START });
    expect(markdown).toBe(
      [
        "## Weekly CI health",
        "",
        "Window: 2026-12-14 to 2026-12-21 (exclusive)",
        "",
        "- Runs: 7 (3 failed)",
        "- Regression rate: 66.7% (2 of 3 runs after green)",
        "- Mean time to green: 30m (1 recovered, 1 still red)",
        "",
        "### Top flaky tests",
        "",
        "| # | Test | Flaky runs | Flake rate |",
        "| --- | --- | --- | --- |",
        "| 1 | api \\> retries | 2/2 | 100.0% |",
        "| 2 | ui \\> renders | 1/3 | 33.3% |",
        "",
      ].join("\n"),
    );
  });

  it("reports missing flakes and recoveries", () => {
    const markdown = renderWeeklyCiHealthMarkdown(
      [{ id: "1", branch: "main", status: "failed", finishedAt: 0 }],
      { title: "CI | weekly" },
    );
    expect(markdown).toContain("## CI \\| weekly\n");
    expect(markdown).not.toContain("Window:");
    expect(markdown).toContain("- Mean time to green: n/a (0 recovered, 1 still red)");
    expect(markdown).toContain("No flaky tests detected.\n");
  });

  it("escapes markdown in test names", () => {
    const markdown = renderWeeklyCiHealthMarkdown([
      {
        id: "1",
        branch: "main",
        status: "passed",
        finishedAt: 0,
        tests: [{ name: "a|b *c*\nd", outcome: "flaky" }],
      },
    ]);
    expect(markdown).toContain("| 1 | a\\|b \\*c\\* d | 1/1 | 100.0% |");
  });

  it("renders an empty week", () => {
    expect(renderWeeklyCiHealthMarkdown([])).toBe("## Weekly CI health\n\nNo CI runs recorded.\n");
  });
});

describe("renderWeeklyCiHealthJson", () => {
  it("renders parseable, deterministic JSON", () => {
    const json = renderWeeklyCiHealthJson(sampleRuns(), { weekStart: WEEK_START, topN: 1 });
    expect(json.endsWith("}\n")).toBe(true);
    expect(json).toBe(renderWeeklyCiHealthJson([...sampleRuns()].reverse(), { weekStart: WEEK_START, topN: 1 }));
    const parsed = JSON.parse(json);
    expect(parsed.weekStart).toBe("2026-12-14T00:00:00.000Z");
    expect(parsed.topFlakyTests).toHaveLength(1);
    expect(parsed.meanTimeToGreenMs).toBe(30 * MINUTE);
  });
});
