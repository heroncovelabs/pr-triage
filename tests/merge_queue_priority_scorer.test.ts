import { describe, expect, it } from "vitest";
import {
  AGE_POINTS_MAX,
  CI_STATUS_WEIGHTS,
  CRITICAL_PATH_POINTS,
  DEFAULT_FREE_CHANGED_LINES,
  DEFAULT_MAX_AGE_MINUTES,
  MAX_PRIORITY_SCORE,
  SIZE_LINE_CAP,
  SIZE_POINTS_MAX,
  isCriticalPath,
  scoreMergeQueue,
  type MergeQueueCandidate,
  type MergeQueueCiStatus,
  type ScoredMergeQueueCandidate,
} from "../src/merge_queue_priority_scorer.js";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");

/** Small plain change with no age, no critical paths and a pending CI run: 10 (CI) + 20 (small) points. */
function base(id: string, overrides: Partial<MergeQueueCandidate> = {}): MergeQueueCandidate {
  return { id, files: ["src/app.ts"], linesAdded: 10, linesDeleted: 5, ageMinutes: 0, ciStatus: "pending", ...overrides };
}

function byId(queue: readonly ScoredMergeQueueCandidate[]): Record<string, ScoredMergeQueueCandidate> {
  return Object.fromEntries(queue.map((entry) => [entry.id, entry]));
}

function ids(queue: readonly ScoredMergeQueueCandidate[]): string[] {
  return queue.map((entry) => entry.id);
}

describe("scoreMergeQueue", () => {
  describe("empty and single candidate inputs", () => {
    it("returns an empty queue for no candidates", () => {
      expect(scoreMergeQueue([])).toEqual([]);
    });

    it("scores a minimal candidate with the default pending CI weight and full size points", () => {
      const queue = scoreMergeQueue([{ id: "pr-1", files: [] }]);
      expect(queue).toHaveLength(1);
      expect(queue[0]).toEqual({
        id: "pr-1",
        score: CI_STATUS_WEIGHTS.pending + SIZE_POINTS_MAX,
        rank: 0,
        breakdown: { age: 0, size: SIZE_POINTS_MAX, criticalPaths: 0, ciStatus: CI_STATUS_WEIGHTS.pending },
        files: [],
        criticalFiles: [],
        touchesCriticalPath: false,
        ageMinutes: 0,
        changedLines: 0,
        ciStatus: "pending",
      });
    });

    it("does not mutate the candidate objects or their file arrays", () => {
      const files = ["src/b.ts", "./src/a.ts", "src/a.ts"];
      const candidate = base("pr-1", { files, linesAdded: 800 });
      const snapshot = JSON.parse(JSON.stringify(candidate));
      const queue = scoreMergeQueue([candidate]);
      expect(queue[0].files).toEqual(["src/a.ts", "src/b.ts"]);
      expect(candidate).toEqual(snapshot);
      expect(files).toEqual(["src/b.ts", "./src/a.ts", "src/a.ts"]);
    });
  });

  describe("age factor", () => {
    it("gives no points for a brand new candidate", () => {
      const [entry] = scoreMergeQueue([base("pr-1", { ageMinutes: 0 })]);
      expect(entry.breakdown.age).toBe(0);
      expect(entry.ageMinutes).toBe(0);
      expect(entry.score).toBe(CI_STATUS_WEIGHTS.pending + SIZE_POINTS_MAX);
    });

    it("scales linearly with waiting time", () => {
      const quarter = scoreMergeQueue([base("a", { ageMinutes: DEFAULT_MAX_AGE_MINUTES / 4 })])[0];
      const half = scoreMergeQueue([base("a", { ageMinutes: DEFAULT_MAX_AGE_MINUTES / 2 })])[0];
      const full = scoreMergeQueue([base("a", { ageMinutes: DEFAULT_MAX_AGE_MINUTES })])[0];
      expect(quarter.breakdown.age).toBe(Math.floor(AGE_POINTS_MAX / 4));
      expect(half.breakdown.age).toBe(Math.floor(AGE_POINTS_MAX / 2));
      expect(full.breakdown.age).toBe(AGE_POINTS_MAX);
    });

    it("caps age points at the maximum for very old candidates", () => {
      const [entry] = scoreMergeQueue([base("a", { ageMinutes: 10_000_000 })]);
      expect(entry.breakdown.age).toBe(AGE_POINTS_MAX);
      expect(entry.ageMinutes).toBe(10_000_000);
    });

    it("floors fractional minutes and clamps negative or non-finite values to zero", () => {
      const queue = byId(
        scoreMergeQueue([
          base("fraction", { ageMinutes: 0.9 }),
          base("negative", { ageMinutes: -500 }),
          base("nan", { ageMinutes: Number.NaN }),
          base("infinite", { ageMinutes: Number.POSITIVE_INFINITY }),
        ]),
      );
      expect(queue.fraction.ageMinutes).toBe(0);
      expect(queue.fraction.breakdown.age).toBe(0);
      expect(queue.negative.ageMinutes).toBe(0);
      expect(queue.negative.breakdown.age).toBe(0);
      expect(queue.nan.ageMinutes).toBe(0);
      expect(queue.infinite.ageMinutes).toBe(0);
    });

    it("derives the wait from enqueuedAt against the shared options.now", () => {
      const [entry] = scoreMergeQueue(
        [base("a", { ageMinutes: undefined, enqueuedAt: NOW - 6 * 60 * 60 * 1000 })],
        { now: NOW },
      );
      expect(entry.ageMinutes).toBe(360);
      expect(entry.breakdown.age).toBe(7); // floor(360 * 30 / 1440)
    });

    it("accepts ISO date strings and Date objects for enqueuedAt and now", () => {
      const queue = byId(
        scoreMergeQueue([
          base("string", { ageMinutes: undefined, enqueuedAt: "2026-01-01T06:00:00.000Z" }),
          base("date", {
            ageMinutes: undefined,
            enqueuedAt: new Date(NOW - 12 * 60 * 60 * 1000),
            now: new Date(NOW),
          }),
        ], { now: "2026-01-01T12:00:00.000Z" }),
      );
      expect(queue.string.ageMinutes).toBe(360);
      expect(queue.date.ageMinutes).toBe(720);
      expect(queue.date.breakdown.age).toBe(15);
    });

    it("treats an enqueuedAt in the future as no wait", () => {
      const [entry] = scoreMergeQueue([base("a", { ageMinutes: undefined, enqueuedAt: NOW + 60_000 })], { now: NOW });
      expect(entry.ageMinutes).toBe(0);
      expect(entry.breakdown.age).toBe(0);
    });

    it("keeps the larger wait when both ageMinutes and enqueuedAt are present", () => {
      const queue = byId(
        scoreMergeQueue(
          [
            base("age-wins", { ageMinutes: 400, enqueuedAt: NOW - 60 * 60 * 1000 }),
            base("timestamp-wins", { ageMinutes: 30, enqueuedAt: NOW - 20 * 60 * 60 * 1000 }),
          ],
          { now: NOW },
        ),
      );
      expect(queue["age-wins"].ageMinutes).toBe(400);
      expect(queue["timestamp-wins"].ageMinutes).toBe(1200);
    });

    it("honours a custom maxAgeMinutes", () => {
      const [entry] = scoreMergeQueue([base("a", { ageMinutes: 60 })], { maxAgeMinutes: 60 });
      expect(entry.breakdown.age).toBe(AGE_POINTS_MAX);
    });

    it("falls back to the default cap for invalid maxAgeMinutes", () => {
      for (const maxAgeMinutes of [0, -10, Number.NaN]) {
        const [entry] = scoreMergeQueue([base("a", { ageMinutes: DEFAULT_MAX_AGE_MINUTES })], { maxAgeMinutes });
        expect(entry.breakdown.age).toBe(AGE_POINTS_MAX);
      }
    });
  });

  describe("change size factor", () => {
    it("gives full size points at or below the free line allowance", () => {
      for (const linesAdded of [0, 10, DEFAULT_FREE_CHANGED_LINES]) {
        const [entry] = scoreMergeQueue([base("a", { linesAdded, linesDeleted: 0 })]);
        expect(entry.breakdown.size).toBe(SIZE_POINTS_MAX);
        expect(entry.changedLines).toBe(linesAdded);
      }
    });

    it("counts added and deleted lines together", () => {
      const [entry] = scoreMergeQueue([base("a", { linesAdded: 40, linesDeleted: 11 })]);
      expect(entry.changedLines).toBe(51);
      // 1 line over the free allowance out of a 1450 line span.
      expect(entry.breakdown.size).toBe(Math.round(SIZE_POINTS_MAX * (1 - 1 / (SIZE_LINE_CAP - DEFAULT_FREE_CHANGED_LINES))));
    });

    it("decreases monotonically as the change grows and reaches zero at the cap", () => {
      const sizes = [0, 100, 400, 800, 1200, SIZE_LINE_CAP, SIZE_LINE_CAP * 10];
      const points = sizes.map((changed) => scoreMergeQueue([base("a", { linesAdded: changed })])[0].breakdown.size);
      expect(points[0]).toBe(SIZE_POINTS_MAX);
      for (let i = 1; i < points.length; i += 1) {
        expect(points[i]).toBeLessThanOrEqual(points[i - 1]);
      }
      expect(points.at(-2)).toBe(0);
      expect(points.at(-1)).toBe(0);
    });

    it("strictly prefers the smaller change when everything else is equal", () => {
      const queue = scoreMergeQueue([
        base("large", { linesAdded: 900, linesDeleted: 0 }),
        base("small", { linesAdded: 20, linesDeleted: 0 }),
        base("medium", { linesAdded: 300, linesDeleted: 0 }),
      ]);
      expect(ids(queue)).toEqual(["small", "medium", "large"]);
      expect(queue[0].score).toBeGreaterThan(queue[1].score);
      expect(queue[1].score).toBeGreaterThan(queue[2].score);
    });

    it("treats missing, negative, fractional and non-finite line counts as whole non-negative lines", () => {
      const queue = byId(
        scoreMergeQueue([
          base("missing", { linesAdded: undefined, linesDeleted: undefined }),
          base("negative", { linesAdded: -100, linesDeleted: -1 }),
          base("fraction", { linesAdded: 60.9, linesDeleted: 0.4 }),
          base("nan", { linesAdded: Number.NaN, linesDeleted: Number.NaN }),
        ]),
      );
      expect(queue.missing.changedLines).toBe(0);
      expect(queue.negative.changedLines).toBe(0);
      expect(queue.fraction.changedLines).toBe(60);
      expect(queue.nan.changedLines).toBe(0);
    });

    it("honours a custom freeChangedLines allowance", () => {
      const free = scoreMergeQueue([base("a", { linesAdded: 100 })], { freeChangedLines: 100 })[0];
      const charged = scoreMergeQueue([base("a", { linesAdded: 100 })], { freeChangedLines: 0 })[0];
      expect(free.breakdown.size).toBe(SIZE_POINTS_MAX);
      expect(charged.breakdown.size).toBeLessThan(SIZE_POINTS_MAX);
    });
  });

  describe("critical path factor", () => {
    it.each([
      ".github/workflows/ci.yml",
      ".circleci/config.yml",
      ".buildkite/pipeline.yml",
      "package-lock.json",
      "services/api/yarn.lock",
      "migrations/20260101_add_users.sql",
      "src/auth/login.ts",
      "src/security/oauth/token.ts",
    ])("awards critical path points for %s", (file) => {
      const [entry] = scoreMergeQueue([base("a", { files: [file] })]);
      expect(entry.touchesCriticalPath).toBe(true);
      expect(entry.criticalFiles).toEqual([file]);
      expect(entry.breakdown.criticalPaths).toBe(CRITICAL_PATH_POINTS);
    });

    it("gives no critical path points for ordinary source files", () => {
      const [entry] = scoreMergeQueue([base("a", { files: ["src/app.ts", "docs/guide.md", "packages/ui/button.tsx"] })]);
      expect(entry.touchesCriticalPath).toBe(false);
      expect(entry.criticalFiles).toEqual([]);
      expect(entry.breakdown.criticalPaths).toBe(0);
    });

    it("awards the points once no matter how many critical paths are touched", () => {
      const [one] = scoreMergeQueue([base("one", { files: ["package-lock.json"] })]);
      const [many] = scoreMergeQueue([
        base("many", { files: ["package-lock.json", ".github/workflows/ci.yml", "src/auth/login.ts"] }),
      ]);
      expect(many.breakdown.criticalPaths).toBe(CRITICAL_PATH_POINTS);
      expect(many.score).toBe(one.score);
      expect(many.criticalFiles).toEqual([".github/workflows/ci.yml", "package-lock.json", "src/auth/login.ts"]);
    });

    it("recognises critical paths after normalising separators and prefixes", () => {
      const [entry] = scoreMergeQueue([base("a", { files: [".\\src\\auth\\login.ts", "  ./package-lock.json  "] })]);
      expect(entry.files).toEqual(["package-lock.json", "src/auth/login.ts"]);
      expect(entry.criticalFiles).toEqual(["package-lock.json", "src/auth/login.ts"]);
    });

    it("does not treat auth or migration test files as critical paths", () => {
      const [entry] = scoreMergeQueue([
        base("a", { files: ["tests/auth/login.test.ts", "migrations/migration_tests.sql"] }),
      ]);
      expect(entry.criticalFiles).toEqual([]);
      expect(entry.breakdown.criticalPaths).toBe(0);
    });

    it("treats extra criticalPaths prefixes as directories or exact files", () => {
      const queue = byId(
        scoreMergeQueue(
          [
            base("dir", { files: ["infra/terraform/main.tf"] }),
            base("exact", { files: ["config/prod.yaml"] }),
            base("sibling", { files: ["infrastructure/notes.md"] }),
            base("nested-file-name", { files: ["src/config/prod.yaml"] }),
          ],
          { criticalPaths: ["./infra/", "config/prod.yaml"] },
        ),
      );
      expect(queue.dir.touchesCriticalPath).toBe(true);
      expect(queue.exact.touchesCriticalPath).toBe(true);
      expect(queue.sibling.touchesCriticalPath).toBe(false);
      expect(queue["nested-file-name"].touchesCriticalPath).toBe(false);
    });

    it("uses only criticalPaths when criticalPathsMode is replace", () => {
      const [entry] = scoreMergeQueue([base("a", { files: ["package-lock.json"] })], {
        criticalPaths: ["infra"],
        criticalPathsMode: "replace",
      });
      expect(entry.touchesCriticalPath).toBe(false);
      expect(entry.breakdown.criticalPaths).toBe(0);

      const [replaced] = scoreMergeQueue([base("a", { files: ["infra/main.tf"] })], {
        criticalPaths: ["infra"],
        criticalPathsMode: "replace",
      });
      expect(replaced.touchesCriticalPath).toBe(true);
    });

    it("exports isCriticalPath for single-path checks", () => {
      expect(isCriticalPath("src/auth/login.ts")).toBe(true);
      expect(isCriticalPath("src/app.ts")).toBe(false);
      expect(isCriticalPath("")).toBe(false);
      expect(isCriticalPath("tests/auth/login.test.ts")).toBe(false);
    });
  });

  describe("CI status factor", () => {
    it.each(Object.entries(CI_STATUS_WEIGHTS) as Array<[MergeQueueCiStatus, number]>)(
      "uses weight %s -> %d",
      (status, weight) => {
        const [entry] = scoreMergeQueue([base("a", { ciStatus: status })]);
        expect(entry.ciStatus).toBe(status);
        expect(entry.breakdown.ciStatus).toBe(weight);
        expect(entry.score).toBe(weight + SIZE_POINTS_MAX);
      },
    );

    it("orders candidates by CI status when everything else is equal", () => {
      const passed = scoreMergeQueue([base("a", { ciStatus: "passed" })])[0].score;
      const pending = scoreMergeQueue([base("a", { ciStatus: "pending" })])[0].score;
      const running = scoreMergeQueue([base("a", { ciStatus: "running" })])[0].score;
      const failed = scoreMergeQueue([base("a", { ciStatus: "failed" })])[0].score;
      const cancelled = scoreMergeQueue([base("a", { ciStatus: "cancelled" })])[0].score;
      const skipped = scoreMergeQueue([base("a", { ciStatus: "skipped" })])[0].score;
      expect(passed).toBeGreaterThan(pending);
      expect(pending).toBeGreaterThan(failed);
      expect(running).toBe(pending);
      expect(cancelled).toBe(failed);
      expect(skipped).toBe(failed);
    });

    it("folds a list of statuses to the one with the highest weight", () => {
      const queue = byId(
        scoreMergeQueue([
          base("has-pass", { ciStatus: ["failed", "passed", "pending"] }),
          base("highest-pending", { ciStatus: ["skipped", "pending", "failed"] }),
          base("all-bad", { ciStatus: ["failed", "cancelled", "skipped"] }),
        ]),
      );
      expect(queue["has-pass"].ciStatus).toBe("passed");
      expect(queue["highest-pending"].ciStatus).toBe("pending");
      expect(queue["all-bad"].ciStatus).toBe("failed");
    });

    it("accepts an empty status list as pending", () => {
      const [entry] = scoreMergeQueue([base("a", { ciStatus: [] })]);
      expect(entry.ciStatus).toBe("pending");
    });

    it("honours custom ciWeights", () => {
      const [entry] = scoreMergeQueue([base("a", { ciStatus: "failed" })], { ciWeights: { failed: 40 } });
      expect(entry.breakdown.ciStatus).toBe(40);
      const queue = scoreMergeQueue(
        [base("passed", { ciStatus: "passed" }), base("failed", { ciStatus: "failed" })],
        { ciWeights: { passed: 0, failed: 50 } },
      );
      expect(ids(queue)).toEqual(["failed", "passed"]);
    });

    it("throws on an unknown CI status", () => {
      expect(() => scoreMergeQueue([base("a", { ciStatus: "green" as MergeQueueCiStatus })])).toThrow(
        /Unknown CI status: green/,
      );
    });

    it("throws on a non-finite CI weight override", () => {
      expect(() => scoreMergeQueue([base("a")], { ciWeights: { passed: Number.NaN } })).toThrow(
        /Invalid CI weight for passed/,
      );
    });
  });

  describe("score aggregation and ordering", () => {
    it("sums the four factors into the score", () => {
      const [entry] = scoreMergeQueue([
        base("a", {
          ageMinutes: 720,
          linesAdded: 0,
          linesDeleted: 0,
          files: [".github/workflows/ci.yml"],
          ciStatus: "passed",
        }),
      ]);
      expect(entry.breakdown).toEqual({
        age: 15,
        size: SIZE_POINTS_MAX,
        criticalPaths: CRITICAL_PATH_POINTS,
        ciStatus: CI_STATUS_WEIGHTS.passed,
      });
      expect(entry.score).toBe(15 + SIZE_POINTS_MAX + CRITICAL_PATH_POINTS + CI_STATUS_WEIGHTS.passed);
    });

    it("clamps the score to 0-100 when the factors add up past the maximum", () => {
      const [entry] = scoreMergeQueue([
        base("a", {
          ageMinutes: 100_000,
          linesAdded: 0,
          linesDeleted: 0,
          files: ["package-lock.json"],
          ciStatus: "passed",
        }),
      ]);
      expect(entry.breakdown.age).toBe(AGE_POINTS_MAX);
      expect(entry.breakdown.size).toBe(SIZE_POINTS_MAX);
      expect(entry.breakdown.criticalPaths).toBe(CRITICAL_PATH_POINTS);
      expect(entry.score).toBe(AGE_POINTS_MAX + SIZE_POINTS_MAX + CRITICAL_PATH_POINTS + CI_STATUS_WEIGHTS.passed);
      expect(entry.score).toBeLessThanOrEqual(MAX_PRIORITY_SCORE);

      const [verbose] = scoreMergeQueue(
        [base("b", { ageMinutes: 100_000, ciStatus: "passed", files: ["package-lock.json"] })],
        { ciWeights: { passed: 60 } },
      );
      expect(verbose.score).toBe(MAX_PRIORITY_SCORE);
    });

    it("clamps the score to zero when negative CI weights outweigh the other factors", () => {
      const [entry] = scoreMergeQueue([base("a", { ageMinutes: 0, ciStatus: "failed" })], {
        ciWeights: { failed: -80 },
      });
      expect(entry.breakdown.ciStatus).toBe(-80);
      expect(entry.score).toBe(0);
    });

    it("returns candidates as a descending priority queue with contiguous ranks", () => {
      const queue = scoreMergeQueue([
        base("blocked", { ciStatus: "failed", linesAdded: 2000 }),
        base("urgent", {
          ageMinutes: 1200,
          files: ["src/auth/session.ts"],
          linesAdded: 5,
          ciStatus: "passed",
        }),
        base("normal", { ageMinutes: 240, linesAdded: 100, ciStatus: "pending" }),
        base("small-green", { ageMinutes: 60, linesAdded: 10, ciStatus: "passed" }),
      ]);
      expect(ids(queue)).toEqual(["urgent", "small-green", "normal", "blocked"]);
      expect(queue.map((entry) => entry.rank)).toEqual([0, 1, 2, 3]);
      for (let i = 1; i < queue.length; i += 1) {
        expect(queue[i - 1].score).toBeGreaterThanOrEqual(queue[i].score);
      }
    });

    it("breaks ties by the ordinally smallest id", () => {
      const queue = scoreMergeQueue([base("pr-10"), base("pr-2"), base("PR-1"), base("pr-1")]);
      expect(ids(queue)).toEqual(["PR-1", "pr-1", "pr-10", "pr-2"]);
      expect(queue.every((entry) => entry.score === queue[0].score)).toBe(true);
      expect(queue.map((entry) => entry.rank)).toEqual([0, 1, 2, 3]);
    });

    it("balances age against change size the same way whatever the input order", () => {
      const older = base("older", { ageMinutes: 1440, linesAdded: 1200, linesDeleted: 0 });
      const smaller = base("smaller", { ageMinutes: 0, linesAdded: 0, linesDeleted: 0 });
      const forward = scoreMergeQueue([older, smaller]);
      const backward = scoreMergeQueue([smaller, older]);
      expect(forward).toEqual(backward);
      const scores = byId(forward);
      // older: age 30, size floor(20 * (1 - 1150/1450)) = 4; smaller: age 0, size 20.
      expect(scores.older.score).toBe(30 + 4 + CI_STATUS_WEIGHTS.pending);
      expect(scores.smaller.score).toBe(0 + 20 + CI_STATUS_WEIGHTS.pending);
      expect(ids(forward)).toEqual(["older", "smaller"]);
    });

    it("normalises, de-duplicates and sorts the files it reports", () => {
      const [entry] = scoreMergeQueue([
        base("a", { files: ["  src\\z.ts ", "./src/a.ts", "src/a.ts", "", "   ", ".//src/b.ts"] }),
      ]);
      expect(entry.files).toEqual(["src/a.ts", "src/b.ts", "src/z.ts"]);
      expect(entry.criticalFiles).toEqual([]);
    });

    it("rejects duplicate candidate ids", () => {
      expect(() => scoreMergeQueue([base("dup"), base("other"), base("dup")])).toThrow(
        /Duplicate merge queue candidate id: dup/,
      );
    });

    it("rejects candidates with an empty or whitespace-only id", () => {
      expect(() => scoreMergeQueue([base("")])).toThrow(/id must be a non-empty string/);
      expect(() => scoreMergeQueue([base("   ")])).toThrow(/id must be a non-empty string/);
    });

    it("rejects a non-array files field", () => {
      const broken = { id: "bad", files: "src/app.ts" } as unknown as MergeQueueCandidate;
      expect(() => scoreMergeQueue([broken])).toThrow(/expected an array of paths/);
    });
  });

  describe("determinism", () => {
    const candidates: MergeQueueCandidate[] = [
      base("pr-7", { ageMinutes: 90, linesAdded: 40, ciStatus: "pending", files: ["src/app.ts"] }),
      base("pr-3", {
        ageMinutes: 300,
        linesAdded: 10,
        ciStatus: "passed",
        files: [".github/workflows/ci.yml"],
        enqueuedAt: NOW - 300 * 60_000,
        now: NOW,
      }),
      base("pr-5", { ageMinutes: 1440, linesAdded: 600, linesDeleted: 200, ciStatus: "running" }),
      base("pr-1", { ageMinutes: 1440, linesAdded: 600, linesDeleted: 200, ciStatus: "running" }),
      base("pr-9", { ageMinutes: 0, linesAdded: 0, ciStatus: "failed", files: ["migrations/001_init.sql"] }),
      base("pr-2", { ageMinutes: 45, linesAdded: 70, ciStatus: "cancelled", files: ["src/auth/jwt.ts"] }),
      base("pr-8", { ageMinutes: 11, linesAdded: 20, ciStatus: "skipped", files: ["tests/app.test.ts"] }),
      base("pr-4", { ageMinutes: 600, linesAdded: 55, ciStatus: "passed", files: ["package-lock.json"] }),
    ];

    it("produces identical output for reversed, rotated and shuffled inputs", () => {
      const expected = scoreMergeQueue(candidates);
      expect(scoreMergeQueue([...candidates].reverse())).toEqual(expected);
      expect(scoreMergeQueue([...candidates.slice(3), ...candidates.slice(0, 3)])).toEqual(expected);
      const shuffled = [candidates[5], candidates[0], candidates[7], candidates[2], candidates[4], candidates[1], candidates[6], candidates[3]];
      expect(scoreMergeQueue(shuffled)).toEqual(expected);
      expect(scoreMergeQueue(candidates)).toEqual(expected);
    });

    it("ranks the same ids in the same order across repeated runs", () => {
      const first = scoreMergeQueue(candidates).map((entry) => [entry.id, entry.score]);
      for (let i = 0; i < 5; i += 1) {
        expect(scoreMergeQueue(candidates).map((entry) => [entry.id, entry.score])).toEqual(first);
      }
    });

    it("returns deterministic output for a fresh copy of the candidates each run", () => {
      const clone = (): MergeQueueCandidate[] => candidates.map((candidate) => ({ ...candidate, files: [...candidate.files] }));
      expect(scoreMergeQueue(clone())).toEqual(scoreMergeQueue(clone()));
    });
  });
});
