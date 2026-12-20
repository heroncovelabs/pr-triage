// Partner integration PR checklist scorer: aggregates checklist items into a
// regression gate decision.
//
// Rules:
//   1. `score` is the sum of `weight` over every item with `passed === true`.
//   2. `maxScore` is the sum of `weight` over every item.
//   3. `passed` is `score >= minScore`.
//   4. Returned items are sorted by `id` (code-unit order).
//   5. Duplicate ids raise an Error.
//
// The module is pure TypeScript with zero dependencies and never mutates its
// inputs.

export interface ChecklistItem {
  /** Stable identifier, unique within a checklist. */
  readonly id: string;
  /** Whether the PR satisfies the checklist item. */
  readonly passed: boolean;
  /** Non-negative contribution of the item to the gate score. */
  readonly weight: number;
}

export interface GateScore {
  /** Sum of weights of passed items. */
  readonly score: number;
  /** Items sorted by id. */
  readonly items: ChecklistItem[];
  /** Sum of weights of all items. */
  readonly maxScore: number;
  /** True when `score >= minScore`. */
  readonly passed: boolean;
}

const compareIds = (a: ChecklistItem, b: ChecklistItem): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Score a partner-integration PR checklist against a regression gate.
 *
 * @throws Error when two items share the same id, when an item weight is not
 *   a finite non-negative number, or when `minScore` is not a finite number.
 */
export function scoreChecklist(
  items: readonly ChecklistItem[],
  minScore: number,
): GateScore {
  if (typeof minScore !== "number" || !Number.isFinite(minScore)) {
    throw new Error(`scoreChecklist: minScore must be a finite number, got ${String(minScore)}`);
  }

  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      throw new Error(`scoreChecklist: duplicate checklist item id "${item.id}"`);
    }
    seen.add(item.id);
    if (typeof item.weight !== "number" || !Number.isFinite(item.weight) || item.weight < 0) {
      throw new Error(
        `scoreChecklist: item "${item.id}" weight must be a finite non-negative number, got ${String(item.weight)}`,
      );
    }
  }

  const sorted = [...items].sort(compareIds);
  let score = 0;
  let maxScore = 0;
  for (const item of sorted) {
    maxScore += item.weight;
    if (item.passed) {
      score += item.weight;
    }
  }

  return {
    score,
    items: sorted,
    maxScore,
    passed: score >= minScore,
  };
}
