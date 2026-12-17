// Deterministic CI failure classifier.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies and only inspects the text it is given. The same input always
// produces the same output.

export type FailureCategory =
  | "code_regression"
  | "type_or_lint"
  | "dependency_or_lockfile"
  | "env_flake"
  | "timeout";

export interface ClassificationResult {
  category: FailureCategory;
  confidence: number;
  reasons: string[];
  matchedLines: string[];
}

interface Rule {
  readonly category: FailureCategory;
  readonly weight: number;
  readonly pattern: RegExp;
  readonly reason: string;
}

interface CategoryEvidence {
  strength: number;
  readonly rules: Set<Rule>;
  readonly reasons: string[];
  readonly lineIndices: Set<number>;
}

// Tie-break order when two categories have equally strong evidence. More
// specific infrastructure/toolchain failures win over the generic
// "a test failed" fallback.
const CATEGORY_PRIORITY: readonly FailureCategory[] = [
  "timeout",
  "dependency_or_lockfile",
  "type_or_lint",
  "env_flake",
  "code_regression",
];

const DEFAULT_CATEGORY: FailureCategory = "code_regression";
const MAX_RULE_WEIGHT = 6;

const RULES: readonly Rule[] = [
  // ---------------------------------------------------------------------
  // Timeouts
  // ---------------------------------------------------------------------
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTest(?:\s+\S+)*?\s+timed out in \d+\s*m?s\b/i,
    reason: "A test exceeded its configured time limit.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bExceeded timeout of \d+\s*m?s\b/i,
    reason: "The test runner exceeded its configured timeout.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTimeout\s*-\s*Async callback was not invoked\b/i,
    reason: "An asynchronous test did not complete before the timeout.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bmaximum execution time\b/i,
    reason: "The CI job exceeded its maximum execution time.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bcontext deadline exceeded\b/i,
    reason: "A context deadline was exceeded.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTimeoutExpired\b/,
    reason: "A subprocess exceeded its timeout.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTimeout\s+\d+\s*m?s\s+exceeded\b/i,
    reason: "A browser or test operation exceeded its timeout.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTimeout of \d+\s*m?s exceeded\b/i,
    reason: "An asynchronous test exceeded its timeout.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\btest timed out after\b/i,
    reason: "A test exceeded its configured time limit.",
  },
  {
    category: "timeout",
    weight: 6,
    pattern: /\bTimeout\s*>\s*\d+(?:\.\d+)?s?\b/i,
    reason: "A test exceeded its configured time limit.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bTimeoutError\b/,
    reason: "The runtime raised a TimeoutError.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bERR_[A-Z_]*TIMEOUT[A-Z_]*\b/,
    reason: "The runtime reported a timeout error code.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\b(?:operation|command|job|build|step)\s+timed out\b/i,
    reason: "A CI operation timed out.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bThe operation was cancel+ed\b/i,
    reason: "The CI operation was canceled, commonly after a job timeout.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bexecution time limit\b/i,
    reason: "The CI job reached its execution time limit.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\btime limit (?:was )?exceeded\b/i,
    reason: "A time limit was exceeded.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bdeadline exceeded\b/i,
    reason: "A deadline was exceeded.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bRead timed out\b/i,
    reason: "A read operation timed out.",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bESOCKETTIMEDOUT\b/i,
    reason: "A socket operation timed out (ESOCKETTIMEDOUT).",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\bETIMEDOUT\b/,
    reason: "A network operation timed out (ETIMEDOUT).",
  },
  {
    category: "timeout",
    weight: 5,
    pattern: /\breached the timeout\b/i,
    reason: "The command reached its timeout.",
  },
  {
    category: "timeout",
    weight: 3,
    pattern: /\btook too long\b/i,
    reason: "The log reports that an operation took too long.",
  },
  {
    category: "timeout",
    weight: 3,
    pattern: /\btime(?:d)?[\s-]*out\b/i,
    reason: "The log mentions a timeout.",
  },

  // ---------------------------------------------------------------------
  // Dependency / lockfile failures
  // ---------------------------------------------------------------------
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bERESOLVE\b/,
    reason: "npm could not resolve the dependency tree (ERESOLVE).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bEINTEGRITY\b/,
    reason: "A package integrity check failed (EINTEGRITY).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bELOCKED\b/,
    reason: "A dependency lockfile could not be written (ELOCKED).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bEUSAGE\b/,
    reason: "npm detected a package.json/lockfile usage error (EUSAGE).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bENOLOCK\b/,
    reason: "npm requires an existing lockfile (ENOLOCK).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bETARGET\b/,
    reason: "npm could not find a matching package version (ETARGET).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bnpm (?:error|ERR!)\s+code E404\b/i,
    reason: "A package was not found in the registry (E404).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bnpm ci can only install\b/i,
    reason: "npm ci requires package.json and the lockfile to be in sync.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bMissing:\s+\S+\s+from lock file\b/i,
    reason: "The lockfile is missing a package required by package.json.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\b(?:Unable to resolve dependency tree|Could not resolve dependenc(?:y|ies))\b/i,
    reason: "The package manager could not resolve the dependency tree.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bConflicting peer dependenc(?:y|ies)\b/i,
    reason: "The dependency tree contains conflicting peer dependencies.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bIntegrity check failed\b/i,
    reason: "A package integrity check failed.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bFailed to resolve import\b/i,
    reason: "The bundler could not resolve an imported package.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bRollup failed to resolve import\b/i,
    reason: "Rollup could not resolve an imported package.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bNo matching version found\b/i,
    reason: "The registry has no version matching the requested range.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bCouldn't find package\b/i,
    reason: "The package manager could not find a requested package.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\bCouldn't find any versions for\b/i,
    reason: "The package manager could not find any usable package version.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\blockfile needs to be updated\b/i,
    reason: "The lockfile is out of date with the package manifest.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 6,
    pattern: /\b(?:broken|outdated|out-of-date) lockfile\b/i,
    reason: "The dependency lockfile is broken or outdated.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bCannot find module\b/i,
    reason: "Node could not resolve a required module.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bModuleNotFoundError\b/,
    reason: "Python could not find an imported module.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bNo module named\b/i,
    reason: "Python could not find an imported module.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bCannot find package\b/i,
    reason: "Node could not resolve a required package.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bMODULE_NOT_FOUND\b/,
    reason: "A required module was not found (MODULE_NOT_FOUND).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bModule not found\b/i,
    reason: "The bundler could not find a module.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bCan't resolve\b/,
    reason: "The bundler could not resolve a module specifier.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bENOTCACHED\b/,
    reason: "A package was missing from the local cache (ENOTCACHED).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bEJSONPARSE\b/,
    reason: "npm could not parse package metadata (EJSONPARSE).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bEBADENGINE\b/,
    reason: "A package engine requirement was not satisfied (EBADENGINE).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bUnsupported engine\b/i,
    reason: "The runtime does not satisfy a package engine requirement.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bInvalid package\.json\b/i,
    reason: "A package.json file is invalid.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bFailed to parse package\.json\b/i,
    reason: "A package.json file could not be parsed.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bnot in this registry\b/i,
    reason: "A requested package is not present in the registry.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bERR_PNPM_[A-Z_]+\b/,
    reason: "pnpm reported a dependency installation error.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\bERR_YARN_[A-Z_]+\b/,
    reason: "Yarn reported a dependency installation error.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /--frozen-lockfile\b/i,
    reason: "The install ran with a frozen lockfile that cannot be updated.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 5,
    pattern: /\blockfile is not up to date\b/i,
    reason: "The lockfile is not up to date with the package manifest.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 4,
    pattern: /\bgyp ERR!/i,
    reason: "A native Node module failed to build (node-gyp).",
  },
  {
    category: "dependency_or_lockfile",
    weight: 4,
    pattern: /\bIntegrity\b[^\n]*\bmismatch\b/i,
    reason: "A package integrity value did not match.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bpeer dep(?:endency)?\b/i,
    reason: "The log references a peer dependency problem.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\block file(?:'s|s)?\b/i,
    reason: "The log references a dependency lock file.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bnode-gyp\b/i,
    reason: "The log references the native module build tool node-gyp.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bnode-pre-gyp\b/i,
    reason: "The log references node-pre-gyp.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bprebuild-install\b/i,
    reason: "The log references prebuild-install.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bPackage\b[^\n]*\bnot found\b/i,
    reason: "A package could not be found.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 3,
    pattern: /\bOut of sync\b/i,
    reason: "A manifest and lockfile are out of sync.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 2,
    pattern: /\bnpm ERR!/,
    reason: "npm reported an error.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 2,
    pattern: /\bnpm error\b/i,
    reason: "npm reported an error.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 2,
    pattern: /\b(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)\b/,
    reason: "The log references a dependency lockfile.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 2,
    pattern: /\blockfile\b/i,
    reason: "The log references a dependency lockfile.",
  },
  {
    category: "dependency_or_lockfile",
    weight: 2,
    pattern: /\b404 Not Found\b/,
    reason: "A registry returned a 404 Not Found response.",
  },

  // ---------------------------------------------------------------------
  // Type / lint failures
  // ---------------------------------------------------------------------
  {
    category: "type_or_lint",
    weight: 6,
    pattern: /\berror TS\d{2,5}\b/i,
    reason: "TypeScript reported a compiler error.",
  },
  {
    category: "type_or_lint",
    weight: 6,
    pattern: /\bType error:/i,
    reason: "A type error was reported.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /\bType '[^']*' is not assignable to type\b/,
    reason: "TypeScript found an incompatible type assignment.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /\bType "[^"]*" is not assignable to type\b/,
    reason: "TypeScript found an incompatible type assignment.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /\bProperty '[^']*' does not exist on type\b/,
    reason: "TypeScript found a property access on an incompatible type.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /^\s*\d+:\d+\s+error\s+/,
    reason: "ESLint reported an error at a source location.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /\b\d+\s+problems?\s*\(\d+\s+errors?/i,
    reason: "ESLint reported lint problems.",
  },
  {
    category: "type_or_lint",
    weight: 5,
    pattern: /\bCode style issues found\b/i,
    reason: "A formatting check found code style issues.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bTS\d{3,5}\b/,
    reason: "The log references a TypeScript diagnostic code.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bis not assignable to type\b/,
    reason: "TypeScript found an incompatible type assignment.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bCannot find name\b/,
    reason: "TypeScript could not resolve a name.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bArgument of type\b/,
    reason: "TypeScript found an argument type mismatch.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bObject is possibly 'undefined'\b/,
    reason: "TypeScript reported a possibly undefined value.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bParsing error:/i,
    reason: "A parser reported a syntax error.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\blint(?:ing)?\s+(?:failed|errors?)\b/i,
    reason: "A lint step failed.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bstylelint\b/i,
    reason: "Stylelint reported findings.",
  },
  {
    category: "type_or_lint",
    weight: 4,
    pattern: /\bprettier\b[^\n]*\berror\b/i,
    reason: "Prettier reported an error.",
  },
  {
    category: "type_or_lint",
    weight: 3,
    pattern: /\beslint\b/i,
    reason: "The log references ESLint.",
  },
  {
    category: "type_or_lint",
    weight: 3,
    pattern: /\b\d+\s+errors?\s+and\s+\d+\s+warnings?\b/i,
    reason: "A lint step reported errors and warnings.",
  },
  {
    category: "type_or_lint",
    weight: 3,
    pattern: /\bTypeScript\b[^\n]*\berror\b/i,
    reason: "The log references a TypeScript error.",
  },
  {
    category: "type_or_lint",
    weight: 3,
    pattern: /\btsc\b[^\n]*\berror\b/i,
    reason: "The TypeScript compiler reported an error.",
  },
  {
    category: "type_or_lint",
    weight: 3,
    pattern: /\bbiome\b[^\n]*\berror\b/i,
    reason: "Biome reported an error.",
  },
  {
    category: "type_or_lint",
    weight: 2,
    pattern: /^\s*\d+:\d+\s+warning\s+/,
    reason: "ESLint reported a warning at a source location.",
  },
  {
    category: "type_or_lint",
    weight: 2,
    pattern: /\bwarning TS\d+\b/,
    reason: "TypeScript reported a warning.",
  },
  {
    category: "type_or_lint",
    weight: 2,
    pattern: /\bType checking and linting\b/i,
    reason: "The log references a type-checking and lint step.",
  },
  {
    category: "type_or_lint",
    weight: 1,
    pattern: /\bFailed to compile\b/i,
    reason: "The build reported a compilation failure.",
  },

  // ---------------------------------------------------------------------
  // Environment / infrastructure flakes
  // ---------------------------------------------------------------------
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bECONNREFUSED\b/,
    reason: "A network connection was refused (ECONNREFUSED).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bENOTFOUND\b/,
    reason: "DNS could not resolve a host (ENOTFOUND).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bEAI_AGAIN\b/,
    reason: "DNS resolution temporarily failed (EAI_AGAIN).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bOut of memory\b/i,
    reason: "A process ran out of memory.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bENOMEM\b/,
    reason: "The OS reported an out-of-memory condition (ENOMEM).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bOOMKilled\b/i,
    reason: "A container was killed after exceeding its memory limit.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bCannot allocate memory\b/i,
    reason: "The OS could not allocate memory.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bNo space left on device\b/i,
    reason: "The runner ran out of disk space.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bENOSPC\b/,
    reason: "The runner ran out of disk space (ENOSPC).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bThe runner has received a shutdown signal\b/i,
    reason: "The CI runner received a shutdown signal.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bReceived a shutdown signal\b/i,
    reason: "The CI runner received a shutdown signal.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bLost communication with the server\b/i,
    reason: "The CI runner lost communication with the server.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bCannot connect to the Docker daemon\b/i,
    reason: "Docker is not available on the runner.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\b(?:connect|read|write)\s+ETIMEDOUT\b/i,
    reason: "A network operation timed out (ETIMEDOUT).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\bnpm (?:error|ERR!)\b[^\n]*\bETIMEDOUT\b/i,
    reason: "npm failed because a network operation timed out (ETIMEDOUT).",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\berrno\s+ETIMEDOUT\b/i,
    reason: "The system reported a network timeout (ETIMEDOUT).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bECONNRESET\b/,
    reason: "A network connection was reset (ECONNRESET).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bECONNABORTED\b/,
    reason: "A network connection was aborted (ECONNABORTED).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bEHOSTUNREACH\b/,
    reason: "A host was unreachable (EHOSTUNREACH).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bENETUNREACH\b/,
    reason: "The network was unreachable (ENETUNREACH).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bENETDOWN\b/,
    reason: "The network was down (ENETDOWN).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bCould not resolve host\b/i,
    reason: "DNS could not resolve a host.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bTemporary failure in name resolution\b/i,
    reason: "DNS resolution temporarily failed.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bName or service not known\b/i,
    reason: "DNS could not resolve a service name.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bNetwork is unreachable\b/i,
    reason: "The network was unreachable.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bno route to host\b/i,
    reason: "There was no route to the host.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bConnection refused\b/i,
    reason: "A network connection was refused.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bConnection reset by peer\b/i,
    reason: "A peer reset the network connection.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bsocket hang up\b/i,
    reason: "A network socket hung up.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bClient network socket disconnected\b/i,
    reason: "A client network socket disconnected.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bself[- ]signed certificate\b/i,
    reason: "TLS failed because of a self-signed certificate.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bUNABLE_TO_VERIFY_LEAF_SIGNATURE\b/,
    reason: "TLS could not verify the certificate chain.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bCERT_HAS_EXPIRED\b/,
    reason: "TLS failed because a certificate expired.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bDEPTH_ZERO_SELF_SIGNED_CERT\b/,
    reason: "TLS failed because of a self-signed certificate.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bcertificate (?:has expired|is not yet valid)\b/i,
    reason: "TLS failed certificate validation.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\b429 Too Many Requests\b/i,
    reason: "A remote service rate-limited the runner (HTTP 429).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bsecondary rate limit\b/i,
    reason: "GitHub applied a secondary rate limit.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\babuse detection\b/i,
    reason: "A remote service triggered abuse detection.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\btoomanyrequests\b/i,
    reason: "A registry rate-limited the runner.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\b502 Bad Gateway\b/i,
    reason: "A remote service returned HTTP 502 Bad Gateway.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\b503 Service Unavailable\b/i,
    reason: "A remote service returned HTTP 503 Service Unavailable.",
  },
  {
    category: "env_flake",
    weight: 6,
    pattern: /\b504 Gateway Time-?out\b/i,
    reason: "A remote service returned HTTP 504 Gateway Timeout.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bupstream connect error\b/i,
    reason: "An upstream service could not be reached.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bstd::bad_alloc\b/,
    reason: "A native process ran out of memory.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bToo many open files\b/i,
    reason: "The runner exhausted its file descriptor limit.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bEMFILE\b/,
    reason: "The runner exhausted its file descriptor limit (EMFILE).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bENFILE\b/,
    reason: "The system exhausted its file table (ENFILE).",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bsignal: killed\b/i,
    reason: "A process was killed by a signal.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bSIGKILL\b/,
    reason: "A process was killed by SIGKILL.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bSIGTERM\b/,
    reason: "A process was terminated by SIGTERM.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bexit (?:code|status) 137\b/i,
    reason: "A process exited with 137, typically after being killed for memory.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bConnection timed out\b/i,
    reason: "A network connection timed out.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bi\/o timeout\b/i,
    reason: "An I/O operation timed out.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bNetwork is down\b/i,
    reason: "The network was down.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bpull access denied\b/i,
    reason: "A container image could not be pulled.",
  },
  {
    category: "env_flake",
    weight: 5,
    pattern: /\bmanifest unknown\b/i,
    reason: "A container image manifest was not found.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bgetaddrinfo\b/i,
    reason: "DNS resolution failed (getaddrinfo).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bnetwork(?:\s+error|\s+failure|\s+unavailable)\b/i,
    reason: "The log reports a network error.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\brate ?limit(?:ed|ing)?\b/i,
    reason: "A remote service rate-limited the runner.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\b500 Internal Server Error\b/i,
    reason: "A remote service returned HTTP 500 Internal Server Error.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bService Unavailable\b/i,
    reason: "A remote service was unavailable.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bBad Gateway\b/i,
    reason: "A remote service returned a bad gateway response.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bconnection termination\b/i,
    reason: "A network connection was terminated.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bServer unavailable\b/i,
    reason: "A remote server was unavailable.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bEAGAIN\b/,
    reason: "A resource was temporarily unavailable (EAGAIN).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bResource temporarily unavailable\b/i,
    reason: "A system resource was temporarily unavailable.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bEACCES\b/,
    reason: "The runner hit a filesystem permission error (EACCES).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bEROFS\b/,
    reason: "The runner filesystem is read-only (EROFS).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bRead-only file system\b/i,
    reason: "The runner filesystem is read-only.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bcommand not found\b/i,
    reason: "A required command is not installed on the runner.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bexit (?:code|status) 127\b/i,
    reason: "A command was not found (exit 127).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bRPC failed\b/i,
    reason: "A Git RPC request failed.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bearly EOF\b/i,
    reason: "A network transfer ended prematurely.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bfatal: unable to access\b/i,
    reason: "Git could not reach the remote repository.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bHTTP\/2 stream\b/i,
    reason: "An HTTP/2 connection failed.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bGOAWAY\b/,
    reason: "An HTTP/2 connection received GOAWAY.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bRST_STREAM\b/,
    reason: "An HTTP/2 stream was reset.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bdial tcp\b/i,
    reason: "A TCP connection failed.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bNot enough memory\b/i,
    reason: "The runner did not have enough memory.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bDisk full\b/i,
    reason: "The runner disk was full.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bInput\/output error\b/i,
    reason: "The runner hit an input/output error.",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bDevice or resource busy\b/i,
    reason: "A device or resource was busy (EBUSY).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bEBUSY\b/,
    reason: "A device or resource was busy (EBUSY).",
  },
  {
    category: "env_flake",
    weight: 4,
    pattern: /\bResource not accessible by integration\b/i,
    reason: "The CI token could not access a required resource.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bpermission denied\b/i,
    reason: "The runner hit a permission error.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bexit (?:code|status) 143\b/i,
    reason: "A process exited with 143 after SIGTERM.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bdocker daemon\b/i,
    reason: "The log references the Docker daemon.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bfetch-pack\b/i,
    reason: "A Git fetch failed.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bindex-pack\b/i,
    reason: "A Git fetch failed while indexing objects.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bunexpected EOF\b/i,
    reason: "A network transfer ended unexpectedly.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bThe requested URL returned error\b/i,
    reason: "A remote Git host returned an HTTP error.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bResource not accessible\b/i,
    reason: "The CI token could not access a required resource.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bI\/O error\b/i,
    reason: "The runner hit an I/O error.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bflaky\b/i,
    reason: "The log describes a flaky failure.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bOOM\b/,
    reason: "The log references an out-of-memory condition.",
  },
  {
    category: "env_flake",
    weight: 3,
    pattern: /\bCanceling since a higher priority run\b/i,
    reason: "The CI run was canceled by a higher-priority run.",
  },
  {
    category: "env_flake",
    weight: 2,
    pattern: /\bKilled\b/,
    reason: "A process was killed.",
  },

  // ---------------------------------------------------------------------
  // Code regressions: failing tests, assertions, runtime errors
  // ---------------------------------------------------------------------
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bAssertionError\b/,
    reason: "A test assertion failed.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bAssertionFailedError\b/,
    reason: "A test assertion failed.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bassertion `left == right` failed\b/i,
    reason: "A Rust assertion failed.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bpanicked at\b/i,
    reason: "A Rust test panicked.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /^\s*panic:/i,
    reason: "The program panicked.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bfatal error:/i,
    reason: "The program hit a fatal runtime error.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bUnhandled ?Rejection\b/i,
    reason: "A test produced an unhandled promise rejection.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bUnhandledPromiseRejection\b/i,
    reason: "A test produced an unhandled promise rejection.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\buncaught exception\b/i,
    reason: "A test produced an uncaught exception.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\bUnhandled Error\b/i,
    reason: "The test runner reported an unhandled error.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /\btest result: FAILED\b/,
    reason: "The test suite reported a failed result.",
  },
  {
    category: "code_regression",
    weight: 5,
    pattern: /^\s*---\s+FAIL:/,
    reason: "Go reported a failing test.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bassert(?:ion)?\b[^\n]*\bfailed\b/i,
    reason: "An assertion failed.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bexpected\b[^\n]*\bto\s+(?:be|equal|have|match|contain|throw|deep\s+equal)\b/i,
    reason: "A test expectation was not met.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bTest Suites:\s*[^\n]*\bfailed\b/i,
    reason: "Jest reported failed test suites.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bTests:\s*\d+\s+failed\b/i,
    reason: "The test summary reports failed tests.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bTest Files\s+\d+\s+failed\b/i,
    reason: "The test summary reports failed test files.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /^\s*FAILED\s+\S+/i,
    reason: "A test failure summary was reported.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bError: expect\(/i,
    reason: "An assertion thrown by the test framework failed.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bSnapshot\b[^\n]*\bmismatched\b/i,
    reason: "A snapshot did not match.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bCoverage\b[^\n]*\bdoes not meet\b/i,
    reason: "Coverage did not meet the configured threshold.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bcoverage threshold\b/i,
    reason: "Coverage did not meet the configured threshold.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\b\d+\s+failing\b/i,
    reason: "The test summary reports failing tests.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\btest failed\b/i,
    reason: "The log reports a failed test.",
  },
  {
    category: "code_regression",
    weight: 4,
    pattern: /\bthrown:/i,
    reason: "The test runner reported a thrown value.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /^\s*FAIL\b/,
    reason: "A test file or suite failed.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /^\s*FAIL\s*$/,
    reason: "The test runner reported failure.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /[✕×✗❌]/,
    reason: "A test case was marked as failed.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bExpected:/,
    reason: "An assertion reported an expected value.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bReceived:/,
    reason: "An assertion reported a received value.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bUncaught\b/,
    reason: "A test produced an uncaught error.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bTypeError:/,
    reason: "A test produced a TypeError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bReferenceError:/,
    reason: "A test produced a ReferenceError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bRangeError:/,
    reason: "A test produced a RangeError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bSyntaxError:/,
    reason: "A test produced a SyntaxError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bEvalError:/,
    reason: "A test produced an EvalError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bURIError:/,
    reason: "A test produced a URIError.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bfailing tests?\b/i,
    reason: "The log references failing tests.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bELIFECYCLE\b/,
    reason: "A package lifecycle script failed.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bpanic \(/i,
    reason: "The program panicked.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /^\s*FAILURES\s*$/i,
    reason: "The test runner printed a failures section.",
  },
  {
    category: "code_regression",
    weight: 3,
    pattern: /\bsnapshot\b[^\n]*\b(?:failed|obsolete)\b/i,
    reason: "A snapshot check failed.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /^\s*●\s+/,
    reason: "Jest reported a failing test.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\bshort test summary info\b/i,
    reason: "pytest printed a short test summary.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\bto(?:Be|Equal|StrictEqual|Match|Contain|HaveLength|Throw|HaveProperty)\w*/,
    reason: "A test matcher assertion failed.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\bsnapshot\b[^\n]*\bwritten\b/i,
    reason: "A snapshot was written during the test run.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\btoMatchSnapshot\b/,
    reason: "A snapshot assertion was used.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\btoMatchInlineSnapshot\b/,
    reason: "An inline snapshot assertion was used.",
  },
  {
    category: "code_regression",
    weight: 2,
    pattern: /\b\d+\s+failed\b/i,
    reason: "The log reports failed tests.",
  },
  {
    category: "code_regression",
    weight: 1,
    pattern: /\bexit (?:code|status) [1-9]\d*\b/i,
    reason: "The command exited with a non-zero status.",
  },
  {
    category: "code_regression",
    weight: 1,
    pattern: /\berrno\s+\d+\b/i,
    reason: "The command reported a non-zero errno.",
  },
];

const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

function normalizeLog(logText: string): string {
  return logText
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^\uFEFF/, "");
}

function emptyResult(): ClassificationResult {
  return {
    category: DEFAULT_CATEGORY,
    confidence: 0,
    reasons: [],
    matchedLines: [],
  };
}

function isBetter(
  candidate: CategoryEvidence,
  candidateCategory: FailureCategory,
  incumbent: CategoryEvidence,
  incumbentCategory: FailureCategory,
): boolean {
  if (candidate.strength !== incumbent.strength) {
    return candidate.strength > incumbent.strength;
  }
  if (candidate.lineIndices.size !== incumbent.lineIndices.size) {
    return candidate.lineIndices.size > incumbent.lineIndices.size;
  }
  return (
    CATEGORY_PRIORITY.indexOf(candidateCategory) <
    CATEGORY_PRIORITY.indexOf(incumbentCategory)
  );
}

export function classifyFailure(logText: string): ClassificationResult {
  if (typeof logText !== "string" || logText.trim() === "") {
    return emptyResult();
  }

  const lines = normalizeLog(logText).split("\n");
  const evidenceByCategory = new Map<FailureCategory, CategoryEvidence>();

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (line.trim() === "") continue;

    for (const rule of RULES) {
      if (!rule.pattern.test(line)) continue;

      let evidence = evidenceByCategory.get(rule.category);
      if (evidence === undefined) {
        evidence = {
          strength: 0,
          rules: new Set<Rule>(),
          reasons: [],
          lineIndices: new Set<number>(),
        };
        evidenceByCategory.set(rule.category, evidence);
      }

      if (rule.weight > evidence.strength) evidence.strength = rule.weight;
      if (!evidence.rules.has(rule)) {
        evidence.rules.add(rule);
        evidence.reasons.push(rule.reason);
      }
      evidence.lineIndices.add(lineIndex);
    }
  }

  if (evidenceByCategory.size === 0) {
    return emptyResult();
  }

  let winnerCategory: FailureCategory | null = null;
  let winnerEvidence: CategoryEvidence | null = null;
  for (const category of CATEGORY_PRIORITY) {
    const evidence = evidenceByCategory.get(category);
    if (evidence === undefined) continue;
    if (
      winnerEvidence === null ||
      winnerCategory === null ||
      isBetter(evidence, category, winnerEvidence, winnerCategory)
    ) {
      winnerCategory = category;
      winnerEvidence = evidence;
    }
  }

  if (winnerCategory === null || winnerEvidence === null) {
    return emptyResult();
  }

  let totalStrength = 0;
  for (const evidence of evidenceByCategory.values()) {
    totalStrength += evidence.strength;
  }

  const strengthFactor = Math.min(1, winnerEvidence.strength / MAX_RULE_WEIGHT);
  const dominance = totalStrength === 0 ? 0 : winnerEvidence.strength / totalStrength;
  const confidence =
    Math.round((0.5 * strengthFactor + 0.5 * dominance) * 100) / 100;

  const matchedLines = [...winnerEvidence.lineIndices]
    .sort((a, b) => a - b)
    .map((index) => lines[index].trim());

  return {
    category: winnerCategory,
    confidence,
    reasons: [...winnerEvidence.reasons],
    matchedLines,
  };
}