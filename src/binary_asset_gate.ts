// Binary asset gate for the files changed by a PR.
//
// Zero runtime dependencies. The caller injects the policy: which extensions
// count as binary assets, which are banned outright, and the size budgets.
// Removed files are ignored (deleting an asset never makes a repo heavier).
// A file whose extension is neither binary nor blocked is not gated.
//
// Every finding is blocking. Findings are sorted ordinally, so the same input
// always produces the same decision.

export type ChangeStatus = "added" | "modified" | "renamed" | "removed";

export interface ChangedFile {
  path: string;
  /** Post-change size in bytes. */
  sizeBytes: number;
  /** Defaults to "modified". */
  status?: ChangeStatus;
}

export interface BinaryAssetPolicy {
  /** Extensions gated as binary assets, e.g. `.png` or `tar.gz`; case-insensitive. */
  binaryExtensions: readonly string[];
  /** Extensions that may never be committed, whatever their size. */
  blockedExtensions?: readonly string[];
  /** Largest allowed size of a single binary asset. */
  maxFileBytes: number;
  /** Per-extension overrides of `maxFileBytes`, keyed like `binaryExtensions`. */
  extensionMaxBytes?: Readonly<Record<string, number>>;
  /** Largest allowed combined size of all gated binary assets. */
  maxTotalBytes?: number;
  /** Exempt paths: exact file paths, or directory prefixes ending in `/`. */
  allowedPaths?: readonly string[];
}

export type AssetFindingCode = "blocked-extension" | "file-too-large" | "total-too-large" | "invalid-size";

export interface AssetFinding {
  code: AssetFindingCode;
  severity: "blocking";
  /** Offending file; null for the aggregate `total-too-large` finding. */
  path: string | null;
  /** Matched extension (lowercase, with leading dot); null for aggregate findings. */
  extension: string | null;
  sizeBytes: number;
  /** Limit that was exceeded; null when no numeric limit applies. */
  limitBytes: number | null;
  message: string;
}

export interface BinaryAssetGateResult {
  decision: "pass" | "block";
  /** Findings sorted by path (aggregate last), code and message. */
  findings: AssetFinding[];
  /** Sorted paths of the gated binary assets. */
  assets: string[];
  /** Combined size of the gated binary assets with a valid size. */
  totalBytes: number;
  /** One-line human-readable verdict. */
  summary: string;
}

const CODE_ORDER: readonly AssetFindingCode[] = ["invalid-size", "blocked-extension", "file-too-large", "total-too-large"];

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

function normalizeExtension(extension: string): string {
  const lower = extension.trim().toLowerCase();
  return lower.startsWith(".") ? lower : `.${lower}`;
}

function isValidLimit(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function assertLimit(name: string, value: number | undefined): void {
  if (value !== undefined && !isValidLimit(value)) {
    throw new RangeError(`Invalid binary asset policy: ${name} must be a finite, non-negative number.`);
  }
}

/** Longest listed extension the path ends with, so `tar.gz` wins over `gz`; null when none match. */
function matchExtension(path: string, extensions: readonly string[]): string | null {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  let best: string | null = null;
  for (const extension of extensions) {
    if (base.length > extension.length && base.endsWith(extension) && (best === null || extension.length > best.length)) {
      best = extension;
    }
  }
  return best;
}

function isAllowed(path: string, allowedPaths: readonly string[]): boolean {
  return allowedPaths.some((allowed) => (allowed.endsWith("/") ? path.startsWith(allowed) : path === allowed));
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function compareFindings(a: AssetFinding, b: AssetFinding): number {
  if (a.path !== b.path) {
    if (a.path === null) return 1;
    if (b.path === null) return -1;
    return compareStrings(a.path, b.path);
  }
  if (a.code !== b.code) return CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code);
  return compareStrings(a.message, b.message);
}

/** Gates changed binary assets against an injected extension and size policy. */
export function evaluateBinaryAssetGate(files: readonly ChangedFile[], policy: BinaryAssetPolicy): BinaryAssetGateResult {
  assertLimit("maxFileBytes", policy.maxFileBytes);
  assertLimit("maxTotalBytes", policy.maxTotalBytes);
  const extensionMax = new Map<string, number>();
  for (const [extension, limit] of Object.entries(policy.extensionMaxBytes ?? {})) {
    assertLimit(`extensionMaxBytes[${extension}]`, limit);
    extensionMax.set(normalizeExtension(extension), limit);
  }
  const binaryExtensions = policy.binaryExtensions.map(normalizeExtension);
  const blockedExtensions = (policy.blockedExtensions ?? []).map(normalizeExtension);
  const allowedPaths = (policy.allowedPaths ?? []).map(normalizePath);

  // Later entries for the same path supersede earlier ones.
  const latest = new Map<string, ChangedFile>();
  for (const file of files) latest.set(normalizePath(file.path), file);

  const findings: AssetFinding[] = [];
  const assets: string[] = [];
  let totalBytes = 0;

  for (const [path, file] of latest) {
    if (path === "" || file.status === "removed" || isAllowed(path, allowedPaths)) continue;
    const blocked = matchExtension(path, blockedExtensions);
    const binary = matchExtension(path, binaryExtensions);
    const extension = blocked ?? binary;
    if (extension === null) continue;
    assets.push(path);

    const size = file.sizeBytes;
    if (!isValidLimit(size)) {
      findings.push({
        code: "invalid-size",
        severity: "blocking",
        path,
        extension,
        sizeBytes: size,
        limitBytes: null,
        message: `${path} reports an invalid size (${String(size)}); the asset cannot be verified.`,
      });
      continue;
    }
    totalBytes += size;

    if (blocked !== null) {
      findings.push({
        code: "blocked-extension",
        severity: "blocking",
        path,
        extension: blocked,
        sizeBytes: size,
        limitBytes: null,
        message: `${path} has blocked extension ${blocked}; files of this type may not be committed.`,
      });
    }
    if (binary === null) continue;
    const limit = extensionMax.get(binary) ?? policy.maxFileBytes;
    if (size > limit) {
      findings.push({
        code: "file-too-large",
        severity: "blocking",
        path,
        extension: binary,
        sizeBytes: size,
        limitBytes: limit,
        message: `${path} is ${size} bytes, over the ${limit}-byte limit for ${binary} assets.`,
      });
    }
  }

  if (policy.maxTotalBytes !== undefined && totalBytes > policy.maxTotalBytes) {
    findings.push({
      code: "total-too-large",
      severity: "blocking",
      path: null,
      extension: null,
      sizeBytes: totalBytes,
      limitBytes: policy.maxTotalBytes,
      message: `Changed binary assets total ${totalBytes} bytes, over the ${policy.maxTotalBytes}-byte budget.`,
    });
  }

  findings.sort(compareFindings);
  assets.sort(compareStrings);
  const blocking = findings.length > 0;
  return {
    decision: blocking ? "block" : "pass",
    findings,
    assets,
    totalBytes,
    summary: blocking
      ? `Binary asset gate blocked: ${plural(findings.length, "finding")} in ${plural(assets.length, "asset")}.`
      : `Binary asset gate passed: ${plural(assets.length, "asset")}, ${totalBytes} bytes.`,
  };
}
