// Deterministic monorepo workspace detection.
//
// Given the manifest files of a repository (repo-relative path -> contents),
// discovers the packages declared by npm/yarn/pnpm workspaces, Python
// projects, Go modules and Cargo crates, then maps changed files and failing
// test paths to the package that owns them (the deepest package root wins).
//
// Only workspace declarations at the repository root are honoured:
// package.json "workspaces", pnpm-workspace.yaml, [tool.uv.workspace],
// go.work and Cargo [workspace]. When an ecosystem declares a workspace, only
// its members count as packages; otherwise every manifest naming a package
// does. Nothing touches the filesystem, the module has zero runtime
// dependencies, and inputs are never mutated.

export type WorkspaceEcosystem = "npm" | "pnpm" | "yarn" | "python" | "go" | "rust";

export interface WorkspacePackage {
  name: string;
  // Repo-relative directory of the package; "." for the repository root.
  root: string;
  ecosystem: WorkspaceEcosystem;
  // Repo-relative path of the manifest that named the package.
  manifest: string;
}

export interface PackageImpact {
  package: WorkspacePackage;
  changedFiles: string[];
  failingTests: string[];
}

export interface WorkspaceImpact {
  packages: PackageImpact[];
  unowned: { changedFiles: string[]; failingTests: string[] };
}

export interface ImpactInput {
  changedFiles?: readonly string[];
  // Test paths as reported by runners; ":line" / ":line:col" suffixes are ignored.
  failingTests?: readonly string[];
  // Absolute checkout path used to relativize absolute paths found in logs.
  repoRoot?: string;
}

export type ManifestFiles = Readonly<Record<string, string>>;

const ECOSYSTEM_ORDER: readonly WorkspaceEcosystem[] = ["npm", "pnpm", "yarn", "python", "go", "rust"];

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Paths

interface ResolvedPath {
  absolute: boolean;
  segments: string[];
}

function resolveSegments(value: string): ResolvedPath | null {
  const slashed = value.trim().replace(/\\/g, "/");
  if (slashed === "") return null;
  const absolute = slashed.startsWith("/") || /^[A-Za-z]:(?:\/|$)/.test(slashed);
  const segments: string[] = [];
  for (const segment of slashed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      // Escaping above the root (repository or filesystem) cannot be owned.
      if (segments.length === 0 || (absolute && segments.length === 1 && segments[0].endsWith(":"))) {
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return { absolute, segments };
}

function joinSegments(segments: readonly string[]): string {
  return segments.length === 0 ? "." : segments.join("/");
}

/** Normalizes a path to repo-relative form, or returns null when it lies outside the repository. */
function toRepoPath(value: string, repoRoot: ResolvedPath | null): string | null {
  const resolved = resolveSegments(value.replace(/:\d+(?::\d+)?$/, ""));
  if (resolved === null) return null;
  if (!resolved.absolute) return joinSegments(resolved.segments);
  if (repoRoot === null) return null;
  const rootSegments = repoRoot.segments;
  if (resolved.segments.length < rootSegments.length) return null;
  for (let i = 0; i < rootSegments.length; i += 1) {
    if (resolved.segments[i] !== rootSegments[i]) return null;
  }
  return joinSegments(resolved.segments.slice(rootSegments.length));
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "." : path.slice(0, slash);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function depthOf(root: string): number {
  return root === "." ? 0 : root.split("/").length;
}

function isOwnedBy(path: string, root: string): boolean {
  return root === "." || path === root || path.startsWith(`${root}/`);
}

// ---------------------------------------------------------------------------
// Globs

const compiledGlobs = new Map<string, RegExp>();

function normalizeGlob(glob: string): string {
  const normalized = glob
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return normalized === "" ? "." : normalized;
}

function globToRegExp(glob: string): RegExp {
  const cached = compiledGlobs.get(glob);
  if (cached !== undefined) return cached;
  let source = "";
  let i = 0;
  while (i < glob.length) {
    const atSegmentStart = i === 0 || glob[i - 1] === "/";
    if (atSegmentStart && glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 3;
    } else if (atSegmentStart && glob.startsWith("**", i) && i + 2 === glob.length) {
      source += ".*";
      i += 2;
    } else if (glob[i] === "*") {
      source += "[^/]*";
      i += 1;
    } else if (glob[i] === "?") {
      source += "[^/]";
      i += 1;
    } else {
      source += /[.+^${}()|[\]\\]/.test(glob[i]) ? `\\${glob[i]}` : glob[i];
      i += 1;
    }
  }
  const compiled = new RegExp(`^${source}$`);
  compiledGlobs.set(glob, compiled);
  return compiled;
}

interface MemberFilter {
  includes: string[];
  excludes: string[];
}

function isMember(dir: string, filter: MemberFilter): boolean {
  const matches = (glob: string): boolean => globToRegExp(normalizeGlob(glob)).test(dir);
  return filter.includes.some(matches) && !filter.excludes.some(matches);
}

// ---------------------------------------------------------------------------
// Minimal manifest readers

function unquote(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(trimmed);
  return quoted === null ? trimmed : quoted[2];
}

function parseJsonObject(content: string | undefined): Record<string, unknown> | null {
  if (content === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Reads the `packages:` list of pnpm-workspace.yaml (block or flow style). */
function parsePnpmPackages(yaml: string): string[] {
  const globs: string[] = [];
  let inPackages = false;
  for (const rawLine of yaml.split(/\r?\n/)) {
    const line = rawLine.replace(/(?:^|\s)#.*$/, "");
    if (line.trim() === "") continue;
    if (/^\S/.test(line)) {
      inPackages = /^packages\s*:/.test(line);
      const flow = /^packages\s*:\s*\[(.*)\]\s*$/.exec(line);
      if (flow !== null) globs.push(...flow[1].split(",").map(unquote).filter((glob) => glob !== ""));
      continue;
    }
    const item = inPackages ? /^\s*-\s*(.+)$/.exec(line) : null;
    if (item !== null) globs.push(unquote(item[1]));
  }
  return globs;
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote !== null) {
      if (char === "\\" && quote === '"') i += 1;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function bracketsBalanced(value: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (const char of value) {
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
    }
  }
  return depth <= 0;
}

type Tables = Map<string, Map<string, string>>;

/**
 * Splits TOML (or INI) content into `table -> key -> raw value`. Multi-line
 * arrays are joined onto one line; array-of-tables sections are skipped.
 */
function parseTables(content: string): Tables {
  const tables: Tables = new Map([["", new Map<string, string>()]]);
  let current: Map<string, string> | null = tables.get("") ?? null;
  let pendingKey: string | null = null;
  let pendingValue = "";
  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (pendingKey !== null) {
      pendingValue += ` ${line}`;
      if (bracketsBalanced(pendingValue)) {
        current?.set(pendingKey, pendingValue);
        pendingKey = null;
      }
      continue;
    }
    if (line === "") continue;
    if (line.startsWith("[[")) {
      current = null;
      continue;
    }
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header !== null) {
      const name = header[1].replace(/\s*\.\s*/g, ".");
      current = tables.get(name) ?? new Map<string, string>();
      tables.set(name, current);
      continue;
    }
    const entry = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (entry === null) continue;
    const [, key, value] = entry;
    if (value.startsWith("[") && !bracketsBalanced(value)) {
      pendingKey = key;
      pendingValue = value;
      continue;
    }
    current?.set(key, value);
  }
  return tables;
}

function tomlString(tables: Tables, table: string, key: string): string | null {
  const raw = tables.get(table)?.get(key);
  if (raw === undefined) return null;
  const match = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(raw);
  if (match === null) return null;
  const value = (match[1] ?? match[2]).trim();
  return value === "" ? null : value;
}

function tomlStrings(tables: Tables, table: string, key: string): string[] {
  const raw = tables.get(table)?.get(key);
  if (raw === undefined || !raw.startsWith("[")) return [];
  return [...raw.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2]);
}

function parseGoWorkUses(content: string): string[] {
  const uses: string[] = [];
  let inBlock = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (inBlock) {
      if (line === ")") inBlock = false;
      else if (line !== "") uses.push(unquote(line));
      continue;
    }
    if (/^use\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    const single = /^use\s+(\S+)$/.exec(line);
    if (single !== null) uses.push(unquote(single[1]));
  }
  return uses;
}

// ---------------------------------------------------------------------------
// Ecosystem detectors

type ManifestIndex = Map<string, string>;

function manifestsNamed(files: ManifestIndex, ...names: string[]): [string, string][] {
  return [...files.entries()].filter(([path]) => names.includes(baseName(path)));
}

function jsPackageManager(files: ManifestIndex, rootManifest: Record<string, unknown> | null): WorkspaceEcosystem {
  const declared = rootManifest?.packageManager;
  if (typeof declared === "string") {
    const tool = /^(npm|pnpm|yarn)@/.exec(declared.trim());
    if (tool !== null) return tool[1] as WorkspaceEcosystem;
  }
  if (files.has("pnpm-workspace.yaml") || files.has("pnpm-lock.yaml")) return "pnpm";
  if (files.has("yarn.lock") || files.has(".yarnrc.yml")) return "yarn";
  return "npm";
}

function jsWorkspaceFilter(files: ManifestIndex, rootManifest: Record<string, unknown> | null): MemberFilter | null {
  const declared = rootManifest?.workspaces;
  const pnpmYaml = files.get("pnpm-workspace.yaml");
  if (declared === undefined && pnpmYaml === undefined) return null;
  const globs =
    declared !== null && typeof declared === "object" && !Array.isArray(declared)
      ? stringsOf((declared as Record<string, unknown>).packages)
      : stringsOf(declared);
  if (pnpmYaml !== undefined) globs.push(...parsePnpmPackages(pnpmYaml));
  return {
    includes: globs.filter((glob) => !glob.startsWith("!")),
    excludes: globs.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1)),
  };
}

function detectJsPackages(files: ManifestIndex): WorkspacePackage[] {
  const rootManifest = parseJsonObject(files.get("package.json"));
  const ecosystem = jsPackageManager(files, rootManifest);
  const filter = jsWorkspaceFilter(files, rootManifest);
  const packages: WorkspacePackage[] = [];
  for (const [manifest, content] of manifestsNamed(files, "package.json")) {
    const root = dirOf(manifest);
    if (root.split("/").includes("node_modules")) continue;
    // A workspace root is the container of the packages, not a package itself.
    if (filter !== null && (root === "." || !isMember(root, filter))) continue;
    const parsed = parseJsonObject(content);
    if (parsed === null) continue;
    const name = typeof parsed.name === "string" && parsed.name.trim() !== "" ? parsed.name.trim() : root;
    packages.push({ name, root, ecosystem, manifest });
  }
  return packages;
}

function pythonPackageName(manifest: string, content: string): string | null {
  const file = baseName(manifest);
  if (file === "setup.py") {
    const match = /\bname\s*=\s*["']([^"']+)["']/.exec(content);
    return match === null ? null : match[1].trim() || null;
  }
  const tables = parseTables(content);
  if (file === "setup.cfg") {
    const raw = tables.get("metadata")?.get("name");
    return raw === undefined ? null : unquote(raw) || null;
  }
  return tomlString(tables, "project", "name") ?? tomlString(tables, "tool.poetry", "name");
}

function detectPythonPackages(files: ManifestIndex): WorkspacePackage[] {
  const rootPyproject = files.get("pyproject.toml");
  const rootTables = rootPyproject === undefined ? null : parseTables(rootPyproject);
  const filter: MemberFilter | null = rootTables?.has("tool.uv.workspace")
    ? {
        includes: tomlStrings(rootTables, "tool.uv.workspace", "members"),
        excludes: tomlStrings(rootTables, "tool.uv.workspace", "exclude"),
      }
    : null;
  // Within one directory, pyproject.toml takes precedence over setup.cfg and setup.py.
  const precedence = ["pyproject.toml", "setup.cfg", "setup.py"];
  const candidates = manifestsNamed(files, ...precedence).sort(
    ([a], [b]) => precedence.indexOf(baseName(a)) - precedence.indexOf(baseName(b)),
  );
  const byRoot = new Map<string, WorkspacePackage>();
  for (const [manifest, content] of candidates) {
    const root = dirOf(manifest);
    if (byRoot.has(root)) continue;
    if (filter !== null && root !== "." && !isMember(root, filter)) continue;
    const name = pythonPackageName(manifest, content);
    if (name !== null) byRoot.set(root, { name, root, ecosystem: "python", manifest });
  }
  return [...byRoot.values()];
}

function detectGoPackages(files: ManifestIndex): WorkspacePackage[] {
  const goWork = files.get("go.work");
  const uses = goWork === undefined ? null : new Set(parseGoWorkUses(goWork).map(normalizeGlob));
  const packages: WorkspacePackage[] = [];
  for (const [manifest, content] of manifestsNamed(files, "go.mod")) {
    const root = dirOf(manifest);
    if (uses !== null && !uses.has(root)) continue;
    const module = /^\s*module\s+(\S+)/m.exec(content);
    if (module !== null) packages.push({ name: unquote(module[1]), root, ecosystem: "go", manifest });
  }
  return packages;
}

function detectRustPackages(files: ManifestIndex): WorkspacePackage[] {
  const rootCargo = files.get("Cargo.toml");
  const rootTables = rootCargo === undefined ? null : parseTables(rootCargo);
  const filter: MemberFilter | null = rootTables?.has("workspace")
    ? {
        includes: tomlStrings(rootTables, "workspace", "members"),
        excludes: tomlStrings(rootTables, "workspace", "exclude"),
      }
    : null;
  const packages: WorkspacePackage[] = [];
  for (const [manifest, content] of manifestsNamed(files, "Cargo.toml")) {
    const root = dirOf(manifest);
    if (filter !== null && root !== "." && !isMember(root, filter)) continue;
    const name = tomlString(root === "." && rootTables !== null ? rootTables : parseTables(content), "package", "name");
    if (name !== null) packages.push({ name, root, ecosystem: "rust", manifest });
  }
  return packages;
}

// ---------------------------------------------------------------------------
// Public API

function comparePackages(a: WorkspacePackage, b: WorkspacePackage): number {
  return (
    compareCodeUnits(a.root, b.root) ||
    ECOSYSTEM_ORDER.indexOf(a.ecosystem) - ECOSYSTEM_ORDER.indexOf(b.ecosystem) ||
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.manifest, b.manifest)
  );
}

/** Discovers workspace packages from manifest contents, sorted by root then ecosystem. */
export function detectWorkspacePackages(files: ManifestFiles): WorkspacePackage[] {
  if (files === null || typeof files !== "object") return [];
  const index: ManifestIndex = new Map();
  for (const [rawPath, content] of Object.entries(files)) {
    if (typeof content !== "string") continue;
    const path = toRepoPath(rawPath, null);
    if (path !== null && path !== ".") index.set(path, content);
  }
  return [
    ...detectJsPackages(index),
    ...detectPythonPackages(index),
    ...detectGoPackages(index),
    ...detectRustPackages(index),
  ].sort(comparePackages);
}

function ownerOf(path: string, packages: readonly WorkspacePackage[]): WorkspacePackage | null {
  let best: WorkspacePackage | null = null;
  for (const candidate of packages) {
    if (!isOwnedBy(path, candidate.root)) continue;
    if (best === null) best = candidate;
    else {
      const deeper = depthOf(candidate.root) - depthOf(best.root);
      if (deeper > 0 || (deeper === 0 && comparePackages(candidate, best) < 0)) best = candidate;
    }
  }
  return best;
}

function resolveRepoRoot(repoRoot: string | undefined): ResolvedPath | null {
  if (typeof repoRoot !== "string") return null;
  const resolved = resolveSegments(repoRoot);
  return resolved !== null && resolved.absolute ? resolved : null;
}

/** Returns the package owning `path` (deepest root wins), or null when none does. */
export function findOwningPackage(
  path: string,
  packages: readonly WorkspacePackage[],
  repoRoot?: string,
): WorkspacePackage | null {
  if (typeof path !== "string" || !Array.isArray(packages)) return null;
  const repoPath = toRepoPath(path, resolveRepoRoot(repoRoot));
  return repoPath === null ? null : ownerOf(repoPath, packages);
}

/** Groups changed files and failing tests by owning package; output is sorted and de-duplicated. */
export function mapPathsToPackages(packages: readonly WorkspacePackage[], input: ImpactInput): WorkspaceImpact {
  const sortedPackages = Array.isArray(packages) ? [...packages].sort(comparePackages) : [];
  const repoRoot = resolveRepoRoot(input?.repoRoot);
  const impacts = new Map<WorkspacePackage, { changedFiles: Set<string>; failingTests: Set<string> }>();
  const unowned = { changedFiles: new Set<string>(), failingTests: new Set<string>() };

  const assign = (paths: readonly string[] | undefined, kind: "changedFiles" | "failingTests"): void => {
    if (!Array.isArray(paths)) return;
    for (const rawPath of paths) {
      if (typeof rawPath !== "string" || rawPath.trim() === "") continue;
      const repoPath = toRepoPath(rawPath, repoRoot);
      const owner = repoPath === null ? null : ownerOf(repoPath, sortedPackages);
      if (owner === null || repoPath === null) {
        unowned[kind].add(repoPath ?? rawPath.trim());
        continue;
      }
      let impact = impacts.get(owner);
      if (impact === undefined) {
        impact = { changedFiles: new Set(), failingTests: new Set() };
        impacts.set(owner, impact);
      }
      impact[kind].add(repoPath);
    }
  };
  assign(input?.changedFiles, "changedFiles");
  assign(input?.failingTests, "failingTests");

  const sortedList = (values: Set<string>): string[] => [...values].sort(compareCodeUnits);
  return {
    packages: [...impacts.entries()]
      .sort(([a], [b]) => comparePackages(a, b))
      .map(([pkg, impact]) => ({
        package: pkg,
        changedFiles: sortedList(impact.changedFiles),
        failingTests: sortedList(impact.failingTests),
      })),
    unowned: { changedFiles: sortedList(unowned.changedFiles), failingTests: sortedList(unowned.failingTests) },
  };
}

/** Convenience wrapper: detects packages from manifests, then maps the input paths to them. */
export function detectWorkspaceImpact(files: ManifestFiles, input: ImpactInput): WorkspaceImpact {
  return mapPathsToPackages(detectWorkspacePackages(files), input);
}
