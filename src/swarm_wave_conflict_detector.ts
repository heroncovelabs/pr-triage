// Intra-wave conflict detection for a parallel wave of Swarm tasks.
//
// Every task in a wave declares the repository-relative files it writes, the
// names it exports and the interface signatures it introduces or changes
// (one entry per exported symbol, e.g. `export function parse(x: string): number`).
// Two tasks in the same wave conflict in one of two ways:
//   - "file_overlap": they both write the same file;
//   - "signature_clash": they declare the same interface symbol with different
//     signatures, or both export the same name.
// Two tasks exporting the same name with an identical declared signature are
// a shared declaration, not a conflict; an export whose declaring path is
// known inherits it from its `interfaces` entry.
//
// Conflicts are emitted one per task pair, sorted by task ids (`a < b`), with
// the sorted set of conflicting paths and the highest severity seen across
// them. The module has zero runtime dependencies, never mutates its input and
// its output does not depend on input order.

export type WaveConflictSeverity = "low" | "medium" | "high";

export const SEVERITY_ORDER: readonly WaveConflictSeverity[] = ["low", "medium", "high"];

export interface InterfaceSignature {
  // Exported symbol name, e.g. "parseLog" or "TriageReport".
  name: string;
  // Canonical signature text. Runs of whitespace are collapsed before
  // comparing, so formatting-only differences are not a clash.
  signature: string;
  // Repository-relative path of the file that declares it, when known.
  path?: string | null;
}

export interface WaveTask {
  id: string;
  // Repository-relative paths written by the task.
  files?: readonly string[];
  // Names the task exports (one entry per exported symbol). A name that also
  // appears in `interfaces` inherits its declaring path from that entry.
  exports?: readonly string[];
  // Interface signatures the task introduces or changes.
  interfaces?: readonly InterfaceSignature[];
}

export interface WaveConflict {
  // Task ids, with a < b.
  a: string;
  b: string;
  // Paths of the overlapping files and of the clashing interface signatures
  // (or of the clashing export), de-duplicated and sorted. Empty only when a
  // clash rests on symbol names alone and neither task named a path.
  paths: string[];
  // "high" for three or more conflicting paths, "medium" for a signature
  // clash or two conflicting paths, "low" for a single overlapping file.
  severity: WaveConflictSeverity;
}

export interface WaveConflictReport {
  // One entry per conflicting task pair, sorted by (a, b).
  conflicts: WaveConflict[];
  // Tasks that conflict with no other task in the wave, sorted.
  conflictFree: string[];
}

export interface WaveConflictDetector {
  // The tasks the detector was built for.
  readonly tasks: readonly WaveTask[];
  // Runs the same deterministic algorithm as `detectWaveConflicts` on those tasks.
  detect(): WaveConflictReport;
  // Runs it on another wave instead; throws on invalid input, like `detectWaveConflicts`.
  detectFor(tasks: readonly WaveTask[]): WaveConflictReport;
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

function normalizeSymbol(name: string): string {
  return name.trim();
}

function normalizeSignature(signature: string): string {
  return signature.replace(/\s+/g, " ").trim();
}

// A validated task, with paths, exports and interfaces normalized.
// Export name -> declaring path, or null when no interface named one.
interface IndexedTask {
  id: string;
  files: Set<string>;
  exports: Map<string, string | null>;
  // Symbol name -> normalized signature and normalized declaring path ("" when
  // the interface entry named no path).
  interfaces: Map<string, { signature: string; path: string }>;
}

function indexTask(task: WaveTask): IndexedTask {
  const files = new Set<string>();
  for (const file of task.files ?? []) {
    const path = normalizePath(file);
    if (path !== "") files.add(path);
  }

  const interfaces = new Map<string, { signature: string; path: string }>();
  for (const entry of task.interfaces ?? []) {
    const name = normalizeSymbol(entry.name);
    if (name === "") throw new Error(`Empty interface name for task ${task.id}`);
    const signature = normalizeSignature(entry.signature);
    const rawPath = entry.path == null ? "" : normalizePath(entry.path);
    const existing = interfaces.get(name);
    if (existing !== undefined) {
      // Re-declaring one symbol inside a task is fine when it is idempotent;
      // two different signatures for one symbol make the task ambiguous.
      if (existing.signature !== signature) {
        throw new Error(`Conflicting signatures for ${name} in task ${task.id}`);
      }
      if (existing.path === "" && rawPath !== "") existing.path = rawPath;
      continue;
    }
    interfaces.set(name, { signature, path: rawPath });
  }

  const exports = new Map<string, string | null>();
  for (const raw of task.exports ?? []) {
    const name = normalizeSymbol(raw);
    if (name === "") throw new Error(`Empty export name for task ${task.id}`);
    if (exports.has(name)) continue;
    // An export entry that matches a declared interface inherits its path; a
    // bare name gets none when no interface names one.
    const declared = interfaces.get(name);
    const path = declared !== undefined && declared.path !== "" ? declared.path : null;
    exports.set(name, path);
  }

  return { id: task.id, files, exports, interfaces };
}

function sharedKeys(a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>): string[] {
  const shared: string[] = [];
  for (const key of a.keys()) {
    if (b.has(key)) shared.push(key);
  }
  return shared;
}

function sameInterfaceSignature(a: IndexedTask, b: IndexedTask, name: string): boolean {
  const left = a.interfaces.get(name);
  const right = b.interfaces.get(name);
  return left !== undefined && right !== undefined && left.signature === right.signature;
}

// Sorted conflicting paths and whether an interface clash was seen, for one pair.
function pairConflict(
  a: IndexedTask,
  b: IndexedTask,
): { paths: string[]; interfaceClash: boolean } {
  const paths = new Set<string>();
  for (const path of a.files) {
    if (b.files.has(path)) paths.add(path);
  }

  let interfaceClash = false;
  for (const name of sharedKeys(a.interfaces, b.interfaces)) {
    const left = a.interfaces.get(name) as { signature: string; path: string };
    const right = b.interfaces.get(name) as { signature: string; path: string };
    if (left.signature === right.signature) continue;
    interfaceClash = true;
    if (left.path !== "") paths.add(left.path);
    if (right.path !== "") paths.add(right.path);
  }

  for (const name of sharedKeys(a.exports, b.exports)) {
    // Exporting one name from both tasks is a clash unless both declare it
    // with the identical signature (a shared declaration).
    if (sameInterfaceSignature(a, b, name)) continue;
    interfaceClash = true;
    const leftPath = a.exports.get(name) as string | null;
    const rightPath = b.exports.get(name) as string | null;
    if (leftPath !== null) paths.add(leftPath);
    if (rightPath !== null) paths.add(rightPath);
  }

  return { paths: [...paths].sort(compareStrings), interfaceClash };
}

function severityFor(pathCount: number, interfaceClash: boolean): WaveConflictSeverity {
  if (pathCount >= 3) return "high";
  if (interfaceClash || pathCount >= 2) return "medium";
  return "low";
}

// Finds every pairwise conflict in the wave. Throws on duplicate task ids,
// blank export/interface names and conflicting re-declarations within a task.
export function detectWaveConflicts(tasks: readonly WaveTask[]): WaveConflictReport {
  const byId = new Map<string, IndexedTask>();
  for (const task of tasks) {
    if (byId.has(task.id)) {
      throw new Error(`Duplicate task id: ${task.id}`);
    }
    byId.set(task.id, indexTask(task));
  }

  const ids = [...byId.keys()].sort(compareStrings);
  const conflicts: WaveConflict[] = [];
  const conflicted = new Set<string>();
  for (let i = 0; i < ids.length; i++) {
    const left = byId.get(ids[i]) as IndexedTask;
    for (let j = i + 1; j < ids.length; j++) {
      const right = byId.get(ids[j]) as IndexedTask;
      const { paths, interfaceClash } = pairConflict(left, right);
      if (paths.length === 0 && !interfaceClash) continue;
      conflicts.push({
        a: ids[i],
        b: ids[j],
        paths,
        severity: severityFor(paths.length, interfaceClash),
      });
      conflicted.add(ids[i]);
      conflicted.add(ids[j]);
    }
  }

  return {
    conflicts,
    conflictFree: ids.filter((id) => !conflicted.has(id)),
  };
}

// Validates `tasks` and binds them to a detector. `detector.detect()` runs the
// same deterministic algorithm as `detectWaveConflicts(tasks)`; invalid input
// throws here, as it would there.
export function buildWaveConflictDetector(tasks: readonly WaveTask[]): WaveConflictDetector {
  detectWaveConflicts(tasks);
  const bound = [...tasks];
  return {
    tasks: bound,
    detect: () => detectWaveConflicts(bound),
    detectFor: (other: readonly WaveTask[]) => detectWaveConflicts(other),
  };
}
