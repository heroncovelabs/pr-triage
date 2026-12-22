// Lockfile conflict prediction for two concurrent dependency change sets.
//
// Zero runtime dependencies. Each side lists the dependency range deltas it
// makes (`from -> to`, with `null` meaning absent). Packages touched by both
// sides are compared: diverging target ranges or a removal racing an update
// will almost certainly conflict in the regenerated lockfile, while reaching
// the same range from different bases is a weaker signal. Identical deltas
// merge cleanly. Results are sorted by package name, so the same inputs always
// produce the same prediction.

export interface LockfileChange {
  name: string;
  /** Range before the change; null when the package is being added. */
  from: string | null;
  /** Range after the change; null when the package is being removed. */
  to: string | null;
}

export type LockfileConflictKind = "range-divergence" | "remove-vs-modify" | "base-mismatch";

export interface LockfileRangeDelta {
  from: string | null;
  to: string | null;
}

export interface LockfileConflict {
  name: string;
  kind: LockfileConflictKind;
  a: LockfileRangeDelta;
  b: LockfileRangeDelta;
  /** Likelihood in [0, 1] that this package produces a lockfile conflict. */
  confidence: number;
  reason: string;
}

export interface LockfileConflictPrediction {
  /** Predicted conflicts sorted by package name. */
  conflicts: LockfileConflict[];
  /** Packages both sides change identically; these merge cleanly. */
  identical: string[];
  /** Likelihood in [0, 1] that merging both sides conflicts; 0 when nothing conflicts. */
  confidence: number;
}

const KIND_CONFIDENCE: Record<LockfileConflictKind, number> = {
  "remove-vs-modify": 0.95,
  "range-divergence": 0.9,
  "base-mismatch": 0.5,
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRange(range: string | null): string | null {
  if (range === null) return null;
  const trimmed = range.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Collapses a change set into one delta per package. Repeated entries for a
 * package are applied in order (first `from`, last `to`); no-op deltas and
 * entries without a name are dropped.
 */
function collapse(changes: readonly LockfileChange[]): Map<string, LockfileRangeDelta> {
  const deltas = new Map<string, LockfileRangeDelta>();
  for (const change of changes) {
    const name = change.name.trim();
    if (name === "") continue;
    const from = normalizeRange(change.from);
    const to = normalizeRange(change.to);
    const previous = deltas.get(name);
    deltas.set(name, { from: previous === undefined ? from : previous.from, to });
  }
  for (const [name, delta] of deltas) {
    if (delta.from === delta.to) deltas.delete(name);
  }
  return deltas;
}

function formatDelta(delta: LockfileRangeDelta): string {
  return `${delta.from ?? "(absent)"} -> ${delta.to ?? "(absent)"}`;
}

function classify(a: LockfileRangeDelta, b: LockfileRangeDelta): { kind: LockfileConflictKind; reason: string } | null {
  if ((a.to === null) !== (b.to === null)) {
    const remover = a.to === null ? "A" : "B";
    return { kind: "remove-vs-modify", reason: `Side ${remover} removes the package while the other side keeps it.` };
  }
  if (a.to !== b.to) {
    return { kind: "range-divergence", reason: `Sides resolve different ranges: A ${formatDelta(a)}, B ${formatDelta(b)}.` };
  }
  if (a.from !== b.from) {
    return { kind: "base-mismatch", reason: `Sides reach the same range from different bases: A ${formatDelta(a)}, B ${formatDelta(b)}.` };
  }
  return null;
}

/** Predicts which packages conflict when lockfile change sets `a` and `b` are merged. */
export function predictLockfileConflicts(
  a: readonly LockfileChange[],
  b: readonly LockfileChange[],
): LockfileConflictPrediction {
  const deltasA = collapse(a);
  const deltasB = collapse(b);
  const shared = [...deltasA.keys()].filter((name) => deltasB.has(name)).sort(compareStrings);

  const conflicts: LockfileConflict[] = [];
  const identical: string[] = [];
  for (const name of shared) {
    const deltaA = deltasA.get(name) as LockfileRangeDelta;
    const deltaB = deltasB.get(name) as LockfileRangeDelta;
    const verdict = classify(deltaA, deltaB);
    if (verdict === null) {
      identical.push(name);
      continue;
    }
    conflicts.push({
      name,
      kind: verdict.kind,
      a: deltaA,
      b: deltaB,
      confidence: KIND_CONFIDENCE[verdict.kind],
      reason: verdict.reason,
    });
  }

  // Independent per-package odds: the merge conflicts unless every package merges cleanly.
  const clean = conflicts.reduce((odds, conflict) => odds * (1 - conflict.confidence), 1);
  return { conflicts, identical, confidence: Math.round((1 - clean) * 1000) / 1000 };
}
