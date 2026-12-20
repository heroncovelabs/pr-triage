// Deterministic merge-queue batch optimizer.
//
// A merge queue lands pull requests in sequential batches: every entry of a
// batch is tested and merged together, then the next batch starts. Two entries
// may not share a batch when they conflict, either explicitly (`conflictsWith`,
// treated as symmetric) or implicitly because they touch the same path. Each
// batch is also bounded by a maximum entry count and a maximum total weight.
//
// Finding the true minimum number of batches is graph colouring with bin
// packing, which is NP-hard, so this module uses a deterministic greedy packer
// in the Welsh-Powell style: entries are visited most-constrained first (most
// conflicts, then heaviest, then earliest in the queue) and each is placed in
// the first open batch it fits, opening a new batch only when none fits. The
// same queue always yields the same batches and the inputs are never mutated.
//
// Zero runtime dependencies.

/** One pull request waiting in the merge queue. */
export interface MergeQueueEntry {
  /** Unique identifier of the entry (for example a pull request id). */
  id: string;
  /**
   * Ids of entries that must not share a batch with this one. The relation is
   * symmetric; ids that are not in the queue and the entry's own id are ignored.
   */
  conflictsWith?: readonly string[];
  /** Paths the entry touches; entries sharing any path conflict. */
  paths?: readonly string[];
  /** Capacity units the entry consumes in a batch. Positive finite; defaults to 1. */
  weight?: number;
}

/** Options for {@link optimizeMergeQueueBatches}. */
export interface MergeQueueBatchOptions {
  /** Maximum number of entries per batch. Positive integer; defaults to unlimited. */
  maxBatchSize?: number;
  /** Maximum total weight per batch. Positive finite number; defaults to unlimited. */
  maxBatchWeight?: number;
}

/** One batch of entries that are tested and merged together. */
export interface MergeQueueBatch {
  /** Zero-based position of the batch in the merge sequence. */
  index: number;
  /** Entry ids in the batch, in original queue order. */
  ids: string[];
  /** Number of entries in the batch. */
  size: number;
  /** Sum of the weights of the entries in the batch. */
  weight: number;
}

interface NormalizedEntry {
  id: string;
  weight: number;
  /** Position in the input queue. */
  position: number;
  /** Queue positions of every entry this one conflicts with. */
  conflicts: Set<number>;
}

interface OpenBatch {
  members: number[];
  weight: number;
}

function requirePositiveInteger(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

function requirePositiveFinite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${String(value)}`);
  }
  return value;
}

function requireStringArray(name: string, value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TypeError(`${name} must be an array of strings`);
  }
  return value;
}

function normalizeQueue(queue: readonly MergeQueueEntry[]): NormalizedEntry[] {
  if (!Array.isArray(queue)) {
    throw new TypeError("queue must be an array of merge queue entries");
  }
  const positions = new Map<string, number>();
  const entries: NormalizedEntry[] = queue.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new TypeError(`queue[${index}] must be an object`);
    }
    if (typeof entry.id !== "string" || entry.id.length === 0) {
      throw new TypeError(`queue[${index}].id must be a non-empty string`);
    }
    if (positions.has(entry.id)) {
      throw new Error(`Duplicate entry id: ${JSON.stringify(entry.id)}`);
    }
    positions.set(entry.id, index);
    return {
      id: entry.id,
      weight: requirePositiveFinite(`queue[${index}].weight`, entry.weight ?? 1),
      position: index,
      conflicts: new Set<number>(),
    };
  });

  const link = (a: number, b: number): void => {
    if (a === b) return;
    entries[a].conflicts.add(b);
    entries[b].conflicts.add(a);
  };

  const pathOwners = new Map<string, number[]>();
  queue.forEach((entry, index) => {
    for (const other of requireStringArray(`queue[${index}].conflictsWith`, entry.conflictsWith)) {
      const otherIndex = positions.get(other);
      if (otherIndex !== undefined) link(index, otherIndex);
    }
    for (const path of requireStringArray(`queue[${index}].paths`, entry.paths)) {
      const owners = pathOwners.get(path) ?? [];
      for (const owner of owners) link(index, owner);
      owners.push(index);
      pathOwners.set(path, owners);
    }
  });

  return entries;
}

/**
 * Packs a merge queue into as few sequential batches as the greedy packer can
 * find while keeping conflicting entries apart and respecting batch capacity.
 *
 * Entries are placed most-constrained first (conflict count descending, then
 * weight descending, then queue position) into the first batch with room and
 * no conflicting member. Batches keep their creation order, and ids inside a
 * batch are listed in original queue order.
 *
 * @throws RangeError when a weight or capacity is invalid, or an entry is
 * heavier than `maxBatchWeight` and could never be batched.
 * @throws TypeError when the queue, an entry, an id, or a list is malformed.
 * @throws Error on duplicate entry ids.
 */
export function optimizeMergeQueueBatches(
  queue: readonly MergeQueueEntry[],
  options: MergeQueueBatchOptions = {},
): MergeQueueBatch[] {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError("options must be an object");
  }
  const maxBatchSize =
    options.maxBatchSize === undefined
      ? Infinity
      : requirePositiveInteger("maxBatchSize", options.maxBatchSize);
  const maxBatchWeight =
    options.maxBatchWeight === undefined
      ? Infinity
      : requirePositiveFinite("maxBatchWeight", options.maxBatchWeight);

  const entries = normalizeQueue(queue);
  for (const entry of entries) {
    if (entry.weight > maxBatchWeight) {
      throw new RangeError(
        `Entry ${JSON.stringify(entry.id)} weight ${entry.weight} exceeds maxBatchWeight ${maxBatchWeight}`,
      );
    }
  }

  const order = [...entries].sort(
    (a, b) =>
      b.conflicts.size - a.conflicts.size || b.weight - a.weight || a.position - b.position,
  );

  const batches: OpenBatch[] = [];
  for (const entry of order) {
    const target = batches.find(
      (batch) =>
        batch.members.length < maxBatchSize &&
        batch.weight + entry.weight <= maxBatchWeight &&
        batch.members.every((member) => !entry.conflicts.has(member)),
    );
    if (target) {
      target.members.push(entry.position);
      target.weight += entry.weight;
    } else {
      batches.push({ members: [entry.position], weight: entry.weight });
    }
  }

  return batches.map((batch, index) => {
    const members = [...batch.members].sort((a, b) => a - b);
    return {
      index,
      ids: members.map((position) => entries[position].id),
      size: members.length,
      weight: batch.weight,
    };
  });
}
