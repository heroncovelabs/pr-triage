// Deterministic mapping of CI failures to monorepo package roots.
//
// Paths are compared after lexical normalization, so equivalent spellings of a
// package root or failure path group together. The module has zero runtime
// dependencies and never mutates its inputs.

export interface PackageFailure {
  file?: string | null;
  filePath?: string | null;
}

export interface PackageFailureGroup<T = PackageFailure> {
  packageRoot: string;
  failures: T[];
}

type PathKind = "relative" | "absolute" | "drive";

interface NormalizedPath {
  value: string;
  kind: PathKind;
  // Number of path segments below the filesystem/repository root.
  depth: number;
  // Relative paths that still start with ".." escape the repository root.
  escapes: boolean;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Normalizes a path for comparison without touching the filesystem.
 *
 * Backslashes become slashes, repeated separators collapse, "." segments are
 * dropped, and ".." pops the previous real segment when that is safe. Leading
 * ".." segments are preserved for relative paths. POSIX absolute paths, drive
 * absolute paths (C:/...) and the relative repository root (".") keep their
 * distinct identities.
 */
function normalizePath(value: unknown): NormalizedPath | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;

  const slashed = trimmed.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  let kind: PathKind = "relative";
  let prefix = "";
  let rest = slashed;

  if (slashed.startsWith("/")) {
    kind = "absolute";
    rest = slashed.slice(1);
  } else {
    const drive = /^([A-Za-z]:)(?:\/|$)/.exec(slashed);
    if (drive !== null) {
      kind = "drive";
      prefix = drive[1];
      rest = slashed.slice(2);
    }
  }

  const segments: string[] = [];
  for (const segment of rest.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      const previous = segments[segments.length - 1];
      if (previous !== undefined && previous !== "..") {
        segments.pop();
      } else if (kind === "relative") {
        segments.push("..");
      }
      // ".." above an absolute root is discarded.
      continue;
    }
    segments.push(segment);
  }

  if (kind === "absolute") {
    return {
      value: `/${segments.join("/")}`,
      kind,
      depth: segments.length,
      escapes: false,
    };
  }

  if (kind === "drive") {
    const suffix = segments.join("/");
    return {
      value: suffix === "" ? `${prefix}/` : `${prefix}/${suffix}`,
      kind,
      depth: segments.length,
      escapes: false,
    };
  }

  return {
    value: segments.length === 0 ? "." : segments.join("/"),
    kind,
    depth: segments.length,
    escapes: segments[0] === "..",
  };
}

function isWithinRoot(path: NormalizedPath, root: NormalizedPath): boolean {
  // "." is the relative repository root: it covers ordinary relative paths
  // only, never absolute files or paths that escape through "..".
  if (root.kind === "relative" && root.value === ".") {
    return path.kind === "relative" && !path.escapes;
  }

  if (path.kind !== root.kind) return false;
  if (path.value === root.value) return true;

  const prefix = root.value.endsWith("/") ? root.value : `${root.value}/`;
  return path.value.startsWith(prefix);
}

function isDeeper(candidate: NormalizedPath, incumbent: NormalizedPath): boolean {
  if (candidate.depth !== incumbent.depth) return candidate.depth > incumbent.depth;
  // Defensive deterministic tie-break; matching roots of equal depth are
  // normally the same normalized path.
  return compareCodeUnits(candidate.value, incumbent.value) < 0;
}

export function mapFailuresToPackages<T extends PackageFailure>(
  failures: readonly T[],
  packageRoots: readonly string[],
): PackageFailureGroup<T>[] {
  if (!Array.isArray(failures) || !Array.isArray(packageRoots)) return [];

  const roots = new Map<string, NormalizedPath>();
  for (const rawRoot of packageRoots) {
    const root = normalizePath(rawRoot);
    if (root === null || roots.has(root.value)) continue;
    roots.set(root.value, root);
  }

  const groups = new Map<string, T[]>();
  for (const failure of failures) {
    if (failure === null || typeof failure !== "object") continue;
    const rawPath = failure.file ?? failure.filePath ?? null;
    const path = normalizePath(rawPath);
    if (path === null) continue;

    let bestRoot: NormalizedPath | null = null;
    for (const root of roots.values()) {
      if (!isWithinRoot(path, root)) continue;
      if (bestRoot === null || isDeeper(root, bestRoot)) bestRoot = root;
    }
    if (bestRoot === null) continue;

    const group = groups.get(bestRoot.value);
    if (group === undefined) groups.set(bestRoot.value, [failure]);
    else group.push(failure);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([packageRoot, grouped]) => ({ packageRoot, failures: grouped }));
}