// Breaking API change detection between two exported symbol inventories.
//
// Zero runtime dependencies. Each inventory lists the exported symbols of a
// module or package. A symbol that disappears is a removed export; a symbol
// whose arity or return kind differs is a changed signature. Arity and return
// kind are only compared when both inventories declare them, so missing
// metadata never produces a false positive. Added exports are not breaking and
// are ignored. Results are sorted by symbol name, then change kind, so the same
// inventories always produce the same records.

export type BreakingApiChangeKind = "removed-export" | "changed-arity" | "changed-return-kind";

export interface ApiSymbol {
  /** Exported name, e.g. `parseConfig`. */
  name: string;
  /** Number of declared parameters; omit for non-callable exports. */
  arity?: number;
  /** Coarse return type label, e.g. `string`, `promise` or `void`. */
  returnKind?: string;
}

export interface BreakingApiChange {
  name: string;
  kind: BreakingApiChangeKind;
  /** Previous value: the arity, return kind, or `"exported"` for removals. */
  before: string;
  /** New value: the arity, return kind, or `"missing"` for removals. */
  after: string;
  /** One-line human-readable description. */
  message: string;
}

const KIND_ORDER: readonly BreakingApiChangeKind[] = ["removed-export", "changed-arity", "changed-return-kind"];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexByName(symbols: readonly ApiSymbol[], label: string): Map<string, ApiSymbol> {
  const index = new Map<string, ApiSymbol>();
  for (const symbol of symbols) {
    if (symbol.arity !== undefined && (!Number.isInteger(symbol.arity) || symbol.arity < 0)) {
      throw new RangeError(`${label} symbol "${symbol.name}" has invalid arity ${symbol.arity}.`);
    }
    if (index.has(symbol.name)) {
      throw new Error(`${label} inventory lists "${symbol.name}" more than once.`);
    }
    index.set(symbol.name, symbol);
  }
  return index;
}

function changesFor(name: string, before: ApiSymbol, after: ApiSymbol | undefined): BreakingApiChange[] {
  if (after === undefined) {
    return [{ name, kind: "removed-export", before: "exported", after: "missing", message: `Export "${name}" was removed.` }];
  }
  const changes: BreakingApiChange[] = [];
  if (before.arity !== undefined && after.arity !== undefined && before.arity !== after.arity) {
    changes.push({
      name,
      kind: "changed-arity",
      before: String(before.arity),
      after: String(after.arity),
      message: `Export "${name}" changed arity from ${before.arity} to ${after.arity}.`,
    });
  }
  const beforeReturn = before.returnKind?.trim();
  const afterReturn = after.returnKind?.trim();
  if (beforeReturn && afterReturn && beforeReturn !== afterReturn) {
    changes.push({
      name,
      kind: "changed-return-kind",
      before: beforeReturn,
      after: afterReturn,
      message: `Export "${name}" changed return kind from ${beforeReturn} to ${afterReturn}.`,
    });
  }
  return changes;
}

function compareChanges(a: BreakingApiChange, b: BreakingApiChange): number {
  return compareStrings(a.name, b.name) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
}

/**
 * Lists the breaking changes between two export inventories. Throws when an
 * inventory names a symbol twice or declares a non-integer or negative arity.
 */
export function detectBreakingApiChanges(
  before: readonly ApiSymbol[],
  after: readonly ApiSymbol[],
): BreakingApiChange[] {
  const previous = indexByName(before, "before");
  const next = indexByName(after, "after");
  const changes: BreakingApiChange[] = [];
  for (const [name, symbol] of previous) changes.push(...changesFor(name, symbol, next.get(name)));
  return changes.sort(compareChanges);
}
