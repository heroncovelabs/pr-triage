// Deterministic test shard rebalancing.
//
// Partitions test files with historical durations across N parallel CI shards
// using longest-processing-time-first (LPT) bin packing: files are taken in
// descending duration order and each goes to the currently lightest shard.
// Ties are broken by file path, shard file count and shard index, so the same
// input always yields the same plan. This module has zero runtime dependencies.

export interface TestFileDuration {
  file: string;
  // Historical duration in milliseconds; must be finite and non-negative.
  durationMs: number;
}

export interface TestShard {
  // Zero-based shard index.
  index: number;
  // Files in assignment order (longest first, then by path).
  files: string[];
  totalDurationMs: number;
}

export interface ShardPlan {
  shards: TestShard[];
  // Sum of all file durations.
  totalDurationMs: number;
  // Duration of the slowest shard, i.e. the wall-clock time of the CI run.
  makespanMs: number;
  // Mean shard duration: the makespan of a perfect split.
  idealShardDurationMs: number;
  // makespanMs / idealShardDurationMs; 1 means perfectly balanced. Defined as
  // 1 when there is no work to distribute.
  imbalanceRatio: number;
}

function validate(tests: readonly TestFileDuration[], shardCount: number): void {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new RangeError(`shardCount must be a positive integer, got ${shardCount}`);
  }
  const seen = new Set<string>();
  for (const { file, durationMs } of tests) {
    if (file === "") {
      throw new Error("test file path must not be empty");
    }
    if (seen.has(file)) {
      throw new Error(`duplicate test file: ${file}`);
    }
    seen.add(file);
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      throw new RangeError(`invalid duration for ${file}: ${durationMs}`);
    }
  }
}

function compareLongestFirst(a: TestFileDuration, b: TestFileDuration): number {
  if (a.durationMs !== b.durationMs) return b.durationMs - a.durationMs;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

// Lowest total duration wins; ties go to the shard with fewer files (so
// zero-duration files still spread out), then to the lowest index.
function lightestShard(shards: readonly TestShard[]): TestShard {
  let lightest = shards[0];
  for (const shard of shards) {
    if (
      shard.totalDurationMs < lightest.totalDurationMs ||
      (shard.totalDurationMs === lightest.totalDurationMs &&
        shard.files.length < lightest.files.length)
    ) {
      lightest = shard;
    }
  }
  return lightest;
}

export function rebalanceTestShards(
  tests: readonly TestFileDuration[],
  shardCount: number,
): ShardPlan {
  validate(tests, shardCount);

  const shards: TestShard[] = Array.from({ length: shardCount }, (_, index) => ({
    index,
    files: [],
    totalDurationMs: 0,
  }));

  for (const test of [...tests].sort(compareLongestFirst)) {
    const shard = lightestShard(shards);
    shard.files.push(test.file);
    shard.totalDurationMs += test.durationMs;
  }

  const totalDurationMs = tests.reduce((sum, test) => sum + test.durationMs, 0);
  const makespanMs = Math.max(...shards.map((shard) => shard.totalDurationMs));
  const idealShardDurationMs = totalDurationMs / shardCount;
  const imbalanceRatio = totalDurationMs === 0 ? 1 : makespanMs / idealShardDurationMs;

  return { shards, totalDurationMs, makespanMs, idealShardDurationMs, imbalanceRatio };
}
