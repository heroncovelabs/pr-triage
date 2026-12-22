// Splits a wave of items into conflict-free batches.
//
// Each item declares the repository-relative paths it touches. Two items
// conflict when they share at least one path, and conflicting items never land
// in the same batch. No batch holds more than `maxBatchSize` items.
//
// The splitter uses as few batches as its greedy placement allows, starting
// from the lower bound `ceil(items / maxBatchSize)`, and keeps batch sizes
// balanced: each item joins the smallest compatible batch, ties broken by the
// lowest batch index. Items are placed most-constrained first (most conflicts,
// then most paths, then id), so the result does not depend on input order.
// Items inside a batch are sorted by id. The module has zero runtime
// dependencies and never mutates its input.

export interface BatchConflictItem {
  id: string;
  // Repository-relative paths the item touches.
  paths: readonly string[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

interface IndexedItem {
  item: BatchConflictItem;
  paths: Set<string>;
  conflicts: number;
}

function sharesPath(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const path of a) {
    if (b.has(path)) return true;
  }
  return false;
}

// Places every item into exactly `count` batches, or returns null when some
// item fits in none of them.
function placeInto(order: readonly IndexedItem[], count: number, maxBatchSize: number): IndexedItem[][] | null {
  const batches: IndexedItem[][] = Array.from({ length: count }, () => []);
  const touched: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  for (const entry of order) {
    let best = -1;
    for (let i = 0; i < count; i++) {
      if (batches[i].length >= maxBatchSize || sharesPath(entry.paths, touched[i])) continue;
      if (best === -1 || batches[i].length < batches[best].length) best = i;
    }
    if (best === -1) return null;
    batches[best].push(entry);
    for (const path of entry.paths) touched[best].add(path);
  }
  return batches;
}

// Partitions `items` into batches of at most `maxBatchSize` items in which no
// two items share a path. Throws on duplicate ids and on a `maxBatchSize` that
// is not a positive integer.
export function splitConflictFreeBatches(
  items: readonly BatchConflictItem[],
  maxBatchSize: number,
): BatchConflictItem[][] {
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1) {
    throw new Error(`maxBatchSize must be a positive integer, got ${maxBatchSize}`);
  }

  const seen = new Set<string>();
  const indexed: IndexedItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`Duplicate item id: ${item.id}`);
    seen.add(item.id);
    const paths = new Set<string>();
    for (const raw of item.paths) {
      const path = normalizePath(raw);
      if (path !== "") paths.add(path);
    }
    indexed.push({ item, paths, conflicts: 0 });
  }
  if (indexed.length === 0) return [];

  for (let i = 0; i < indexed.length; i++) {
    for (let j = i + 1; j < indexed.length; j++) {
      if (!sharesPath(indexed[i].paths, indexed[j].paths)) continue;
      indexed[i].conflicts++;
      indexed[j].conflicts++;
    }
  }

  const order = [...indexed].sort(
    (a, b) =>
      b.conflicts - a.conflicts ||
      b.paths.size - a.paths.size ||
      compareStrings(a.item.id, b.item.id),
  );

  // With one batch per item every placement succeeds, so this terminates.
  for (let count = Math.ceil(order.length / maxBatchSize); ; count++) {
    const batches = placeInto(order, count, maxBatchSize);
    if (batches === null) continue;
    return batches.map((batch) =>
      batch
        .map((entry) => entry.item)
        .sort((a, b) => compareStrings(a.id, b.id)),
    );
  }
}
