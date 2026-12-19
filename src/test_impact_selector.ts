// Deterministic test impact selection.
//
// Maps changed file paths onto a static import/ownership graph and selects the
// minimal set of affected test targets, plus always-run smoke targets. Changes
// to configuration or lockfiles invalidate the graph, so they fall back to the
// full suite. This module has zero runtime dependencies.

export interface ImpactGraph {
  // Every runnable test target (usually a test file path).
  testTargets: readonly string[];
  // Module path -> module paths it imports directly. Test targets may appear
  // as keys so that their imports are traced too.
  imports?: Readonly<Record<string, readonly string[]>>;
  // Test target -> paths it owns. An entry ending in "/" owns a whole
  // directory; any other entry owns exactly that file.
  ownership?: Readonly<Record<string, readonly string[]>>;
}

export interface SelectionOptions {
  // Targets that always run, whether or not they are affected.
  smokeTargets?: readonly string[];
  // Patterns that force the full suite. Patterns without "/" match the file
  // basename; patterns with "/" match the whole path. `*` matches within one
  // path segment. Defaults to DEFAULT_FULL_SUITE_PATTERNS.
  fullSuitePatterns?: readonly string[];
}

export interface TestSelection {
  fullSuite: boolean;
  // Sorted, de-duplicated targets to run, smoke targets included.
  targets: string[];
  smokeTargets: string[];
  // Changed files that forced the full suite, sorted.
  fullSuiteTriggers: string[];
  // Affected target -> sorted changed files that reach it.
  reasons: Record<string, string[]>;
  // Changed files that reach no test target, sorted.
  unmappedFiles: string[];
}

export const DEFAULT_FULL_SUITE_PATTERNS: readonly string[] = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "tsconfig*.json",
  "vitest.config.*",
  "vite.config.*",
  "jest.config.*",
];

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function patternToRegExp(pattern: string): RegExp {
  const source = normalizePath(pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`);
}

function matchesPattern(path: string, pattern: string): boolean {
  const subject = pattern.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1);
  return patternToRegExp(pattern).test(subject);
}

function buildReverseImports(
  imports: Readonly<Record<string, readonly string[]>>,
): Map<string, Set<string>> {
  const importers = new Map<string, Set<string>>();
  for (const [importer, deps] of Object.entries(imports)) {
    const from = normalizePath(importer);
    for (const dep of deps) {
      const to = normalizePath(dep);
      let set = importers.get(to);
      if (set === undefined) {
        set = new Set();
        importers.set(to, set);
      }
      set.add(from);
    }
  }
  return importers;
}

// All files that depend on `start`, transitively, including `start` itself.
function collectDependents(start: string, importers: Map<string, Set<string>>): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const importer of importers.get(current) ?? []) {
      if (!seen.has(importer)) {
        seen.add(importer);
        queue.push(importer);
      }
    }
  }
  return seen;
}

function ownsPath(owned: string, path: string): boolean {
  return owned.endsWith("/") ? path.startsWith(owned) : path === owned;
}

export function selectAffectedTests(
  changedFiles: readonly string[],
  graph: ImpactGraph,
  options: SelectionOptions = {},
): TestSelection {
  const changed = sortedUnique(changedFiles.map(normalizePath).filter((path) => path !== ""));
  const allTargets = sortedUnique(graph.testTargets.map(normalizePath));
  const smokeTargets = sortedUnique((options.smokeTargets ?? []).map(normalizePath));
  const patterns = options.fullSuitePatterns ?? DEFAULT_FULL_SUITE_PATTERNS;

  const fullSuiteTriggers = changed.filter((path) =>
    patterns.some((pattern) => matchesPattern(path, pattern)),
  );
  if (fullSuiteTriggers.length > 0) {
    return {
      fullSuite: true,
      targets: sortedUnique([...allTargets, ...smokeTargets]),
      smokeTargets,
      fullSuiteTriggers,
      reasons: {},
      unmappedFiles: [],
    };
  }

  const targetSet = new Set(allTargets);
  const importers = buildReverseImports(graph.imports ?? {});
  const ownership = Object.entries(graph.ownership ?? {}).map(
    ([target, owned]) => [normalizePath(target), owned.map(normalizePath)] as const,
  );

  const reasonSets = new Map<string, Set<string>>();
  const addReason = (target: string, file: string): void => {
    let set = reasonSets.get(target);
    if (set === undefined) {
      set = new Set();
      reasonSets.set(target, set);
    }
    set.add(file);
  };

  const unmappedFiles: string[] = [];
  for (const file of changed) {
    let mapped = false;
    for (const dependent of collectDependents(file, importers)) {
      if (targetSet.has(dependent)) {
        addReason(dependent, file);
        mapped = true;
      }
    }
    for (const [target, owned] of ownership) {
      if (owned.some((entry) => ownsPath(entry, file))) {
        addReason(target, file);
        mapped = true;
      }
    }
    if (!mapped) unmappedFiles.push(file);
  }

  const reasons: Record<string, string[]> = {};
  for (const target of sortedUnique(reasonSets.keys())) {
    reasons[target] = sortedUnique(reasonSets.get(target) as Set<string>);
  }

  return {
    fullSuite: false,
    targets: sortedUnique([...Object.keys(reasons), ...smokeTargets]),
    smokeTargets,
    fullSuiteTriggers: [],
    reasons,
    unmappedFiles,
  };
}

export function explainSelection(selection: TestSelection): string {
  const lines: string[] = [];
  const smoke = new Set(selection.smokeTargets);

  if (selection.fullSuite) {
    lines.push(`Full suite: ${selection.targets.length} target(s)`);
    lines.push(`Triggered by: ${selection.fullSuiteTriggers.join(", ")}`);
  } else {
    lines.push(`Selected ${selection.targets.length} target(s):`);
    for (const target of selection.targets) {
      const causes = selection.reasons[target] ?? [];
      const parts: string[] = [];
      if (causes.length > 0) parts.push(`affected by ${causes.join(", ")}`);
      if (smoke.has(target)) parts.push("smoke");
      lines.push(`- ${target} (${parts.join("; ")})`);
    }
    if (selection.unmappedFiles.length > 0) {
      lines.push(`Unmapped changes: ${selection.unmappedFiles.join(", ")}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
