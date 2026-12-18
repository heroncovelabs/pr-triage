// Deterministic severity ranking for CI failure findings.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies, treats its inputs as read-only, and uses only fixed lookup
// tables and non-global regular expressions. The same input always produces
// the same score and ordering.

import type { FailureEcosystem, FailureFinding } from "./types.js";

export type SeverityCategory =
  | "build"
  | "security"
  | "type"
  | "test"
  | "lint"
  | "unknown";

export interface SeverityScore {
  category: SeverityCategory;
  score: number;
  reasons: string[];
}

export const SEVERITY_ORDER: readonly SeverityCategory[] = [
  "build",
  "security",
  "type",
  "test",
  "lint",
  "unknown",
];

export const SEVERITY_BASE_SCORE: Readonly<Record<SeverityCategory, number>> = {
  build: 500,
  security: 400,
  type: 300,
  test: 200,
  lint: 100,
  unknown: 0,
};

type TextCategory = Exclude<SeverityCategory, "unknown">;

interface SignalRule {
  category: TextCategory;
  weight: number;
  pattern: RegExp;
  reason: string;
}

interface BaselineSignal {
  category: TextCategory;
  weight: number;
  reason: string;
}

const TEXT_OVERRIDE_WEIGHT = 10;

const SIGNAL_RULES: readonly SignalRule[] = [
  // Build
  {
    category: "build",
    weight: 10,
    pattern:
      /\bbuild failed\b|\bfailed to build\b|\bbuild error\b|\berror during build\b|\bbuild exited\b|\bnpm run build\b|\byarn build\b|\bpnpm build\b|\bnext build\b/i,
    reason: "The log reports a build failure.",
  },
  {
    category: "build",
    weight: 10,
    pattern:
      /\bfailed to compile\b|\bcompilation failed\b|\bcompilation error\b|\bcompile error\b/i,
    reason: "The log reports a compilation failure.",
  },
  {
    category: "build",
    weight: 9,
    pattern: /\bwebpack\b|\brollup\b|\bvite\b|\besbuild\b|\bparcel\b|\btsup\b/i,
    reason: "A bundler or build tool is named in the failure.",
  },
  {
    category: "build",
    weight: 9,
    pattern:
      /\bmodule not found\b|\bcannot find module\b|\bfailed to resolve import\b|\bcould not resolve\b/i,
    reason: "Module resolution failed during the build.",
  },
  {
    category: "build",
    weight: 8,
    pattern: /\bSyntaxError\b/,
    reason: "A syntax error prevented the build from parsing its input.",
  },
  {
    category: "build",
    weight: 8,
    pattern: /\bbundl(?:e|ed|er|ing)\b/i,
    reason: "The failure mentions bundling.",
  },

  // Security
  {
    category: "security",
    weight: 10,
    pattern:
      /\bsecurity advisory\b|\bsecurity scan\b|\bsecurity audit\b|\bsecurity vulnerability\b|\bsecurity issue\b|\bsecurity risk\b|\bsecurity alert\b/i,
    reason: "The failure references a security advisory or scan.",
  },
  {
    category: "security",
    weight: 10,
    pattern: /\b(?:npm|yarn|pnpm)\s+audit\b/i,
    reason: "A package manager security audit reported a problem.",
  },
  {
    category: "security",
    weight: 10,
    pattern: /\bdependabot\b|\bsnyk\b|\bcodeql\b|\btrivy\b|\bgrype\b|\bosv-scanner\b/i,
    reason: "A security scanning tool is named in the failure.",
  },
  {
    category: "security",
    weight: 9,
    pattern: /\bCVE-\d{4}-\d{4,}\b/i,
    reason: "A CVE identifier indicates a known security vulnerability.",
  },
  {
    category: "security",
    weight: 9,
    pattern: /\bGHSA-[A-Za-z0-9-]+\b/,
    reason: "A GitHub security advisory identifier is present.",
  },
  {
    category: "security",
    weight: 9,
    pattern: /\bvulnerabilit(?:y|ies)\b|\bvulnerable\b/i,
    reason: "The failure reports a vulnerable dependency or component.",
  },
  {
    category: "security",
    weight: 9,
    pattern:
      /\bXSS\b|\bCSRF\b|\bSSRF\b|\bSQL injection\b|\bremote code execution\b|\bprivilege escalation\b|\bdirectory traversal\b|\bpath traversal\b|\bprototype pollution\b|\binsecure deserialization\b|\bopen redirect\b|\bcross-site scripting\b|\bcross-site request forgery\b|\bserver-side request forgery\b/i,
    reason: "The failure describes a security weakness.",
  },
  {
    category: "security",
    weight: 9,
    pattern:
      /\bmalware\b|\bmalicious package\b|\bbackdoor\b|\bsupply chain\b|\bleaked secret\b|\bexposed credentials?\b|\bhard-?coded credentials?\b/i,
    reason: "The failure describes malicious or exposed code or credentials.",
  },
  {
    category: "security",
    weight: 5,
    pattern: /\bcritical severity\b|\bhigh severity\b|\bmoderate severity\b|\blow severity\b/i,
    reason: "The failure includes a security severity rating.",
  },

  // Type
  {
    category: "type",
    weight: 10,
    pattern: /\berror TS\d{2,5}\b/i,
    reason: "TypeScript reported a compiler error.",
  },
  {
    category: "type",
    weight: 10,
    pattern: /\btype error:/i,
    reason: "A type error was reported.",
  },
  {
    category: "type",
    weight: 10,
    pattern: /\btypecheck\b|\btype-check\b|\btype check(?:ing)?\b/i,
    reason: "The failure references a type-checking step.",
  },
  {
    category: "type",
    weight: 9,
    pattern:
      /\bnot assignable to type\b|\bcannot find name\b|\bdoes not exist on type\b|\bargument of type\b|\bobject is possibly\b|\bincompatible types?\b|\btype mismatch\b/i,
    reason: "The failure contains a type-system diagnostic.",
  },
  {
    category: "type",
    weight: 9,
    pattern: /\bmypy\b|\bpyright\b|\bpytype\b/i,
    reason: "A static type checker is named in the failure.",
  },
  {
    category: "type",
    weight: 8,
    pattern: /\bTS\d{3,5}\b/,
    reason: "The failure references a TypeScript diagnostic code.",
  },
  {
    category: "type",
    weight: 8,
    pattern: /\btypescript\b|\btsc\b/i,
    reason: "The failure references the TypeScript compiler.",
  },

  // Test
  {
    category: "test",
    weight: 10,
    pattern: /\bAssertionError\b/,
    reason: "An assertion failed in a test.",
  },
  {
    category: "test",
    weight: 9,
    pattern: /^\s*FAIL(?:ED)?\b/im,
    reason: "A test runner reported a failing test.",
  },
  {
    category: "test",
    weight: 9,
    pattern: /\btests? failed\b|\bfailing tests?\b/i,
    reason: "The failure reports failing tests.",
  },
  {
    category: "test",
    weight: 9,
    pattern: /\bexpected\b[^\n]*\bto (?:be|equal|have|match|contain|throw)\b/i,
    reason: "An assertion compared an expected and actual value.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /^\s*(?:Expected|Received):/im,
    reason: "The failure contains assertion diff output.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /\bassert(?:ion)?\b[^\n]*\bfailed\b/i,
    reason: "An assertion failed.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /\bsnapshot\b[^\n]*\bmismatch\b/i,
    reason: "A snapshot assertion failed.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /[✕✗×]/,
    reason: "The failure contains a test-runner failure marker.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /\bnot ok\b/i,
    reason: "A TAP-style test reported failure.",
  },
  {
    category: "test",
    weight: 8,
    pattern: /\bshort test summary info\b/i,
    reason: "pytest reported a summary of failing tests.",
  },
  {
    category: "test",
    weight: 6,
    pattern: /\bpytest\b|\bvitest\b|\bjest\b|\bmocha\b/i,
    reason: "A test runner is named in the failure.",
  },

  // Lint
  {
    category: "lint",
    weight: 10,
    pattern: /\beslint\b/i,
    reason: "ESLint reported a problem.",
  },
  {
    category: "lint",
    weight: 10,
    pattern: /\blint(?:ing)?\s+(?:failed|errors?)\b/i,
    reason: "A lint step failed.",
  },
  {
    category: "lint",
    weight: 9,
    pattern:
      /\bstylelint\b|\bprettier\b|\bbiome\b|\bruff\b|\bflake8\b|\bpylint\b|\brubocop\b/i,
    reason: "A lint or formatting tool is named in the failure.",
  },
  {
    category: "lint",
    weight: 9,
    pattern: /\b\d+ problems?\s*\(\d+ errors?/i,
    reason: "A linter reported problems.",
  },
  {
    category: "lint",
    weight: 8,
    pattern: /^\s*\d+:\d+\s+(?:error|warning)\b/im,
    reason: "A linter reported a problem at a source location.",
  },
  {
    category: "lint",
    weight: 8,
    pattern: /\bcode style\b/i,
    reason: "A formatting check reported code style issues.",
  },
  {
    category: "lint",
    weight: 7,
    pattern: /\bno-unused-vars\b|\bno-undef\b|\bmax-len\b/i,
    reason: "The failure names a lint rule.",
  },
  {
    category: "lint",
    weight: 5,
    pattern: /\blint\b/i,
    reason: "The failure mentions linting.",
  },
];

function getBaseline(ecosystem: FailureEcosystem): BaselineSignal | null {
  switch (ecosystem) {
    case "tsc":
      return {
        category: "type",
        weight: 6,
        reason: "The tsc ecosystem indicates a type-checking failure.",
      };
    case "eslint":
      return {
        category: "lint",
        weight: 6,
        reason: "The eslint ecosystem indicates a lint failure.",
      };
    case "vitest":
      return {
        category: "test",
        weight: 4,
        reason: "The vitest ecosystem indicates a test failure.",
      };
    case "jest":
      return {
        category: "test",
        weight: 4,
        reason: "The jest ecosystem indicates a test failure.",
      };
    case "pytest":
      return {
        category: "test",
        weight: 4,
        reason: "The pytest ecosystem indicates a test failure.",
      };
    default:
      return null;
  }
}

/**
 * Classifies a finding into a severity category and returns a deterministic
 * score. Higher scores are more severe; category base scores are spaced far
 * enough apart that every build failure outranks every security failure, and
 * so on down the order.
 */
export function rankFailureSeverity(failure: FailureFinding): SeverityScore {
  if (failure === null || typeof failure !== "object" || Array.isArray(failure)) {
    throw new TypeError("failure must be a FailureFinding object");
  }

  const summary = typeof failure.summary === "string" ? failure.summary : "";
  const testName = typeof failure.testName === "string" ? failure.testName : "";
  const text = `${summary}\n${testName}`;

  const textScores: Record<TextCategory, number> = {
    build: 0,
    security: 0,
    type: 0,
    test: 0,
    lint: 0,
  };
  const matchedRules: SignalRule[] = [];

  for (const rule of SIGNAL_RULES) {
    if (rule.pattern.test(text)) {
      textScores[rule.category] += rule.weight;
      matchedRules.push(rule);
    }
  }

  let bestTextCategory: TextCategory | null = null;
  let bestTextScore = 0;
  for (const category of SEVERITY_ORDER) {
    if (category === "unknown") continue;
    if (textScores[category] > bestTextScore) {
      bestTextCategory = category;
      bestTextScore = textScores[category];
    }
  }

  const baseline = getBaseline(failure.ecosystem);
  let chosen: SeverityCategory;
  if (baseline !== null) {
    chosen =
      bestTextCategory !== null && bestTextScore >= TEXT_OVERRIDE_WEIGHT
        ? bestTextCategory
        : baseline.category;
  } else {
    chosen = bestTextCategory ?? "unknown";
  }

  if (chosen === "unknown") {
    return {
      category: chosen,
      score: 0,
      reasons: ["No build, security, type, test, or lint signals were found."],
    };
  }

  const evidence =
    textScores[chosen] + (chosen === baseline?.category ? baseline.weight : 0);
  const score = SEVERITY_BASE_SCORE[chosen] + Math.min(evidence, 99);

  const reasons: string[] = [];
  const seenReasons = new Set<string>();
  if (baseline !== null) {
    reasons.push(baseline.reason);
    seenReasons.add(baseline.reason);
  }
  for (const rule of matchedRules) {
    if (rule.category === chosen && !seenReasons.has(rule.reason)) {
      reasons.push(rule.reason);
      seenReasons.add(rule.reason);
    }
  }

  return { category: chosen, score, reasons };
}

interface RankedFailure {
  failure: FailureFinding;
  index: number;
  severity: SeverityScore;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Returns a new array ordered most-severe first. Ties are broken by file,
 * line, summary, test name, ecosystem, and finally the original position, so
 * the result is deterministic and the input array is never mutated.
 */
export function sortFailuresBySeverity(
  failures: readonly FailureFinding[],
): FailureFinding[] {
  const ranked: RankedFailure[] = failures.map((failure, index) => ({
    failure,
    index,
    severity: rankFailureSeverity(failure),
  }));

  ranked.sort((a, b) => {
    const byScore = b.severity.score - a.severity.score;
    if (byScore !== 0) return byScore;

    const byFile = compareStrings(a.failure.file ?? "", b.failure.file ?? "");
    if (byFile !== 0) return byFile;

    const byLine = (a.failure.line ?? 0) - (b.failure.line ?? 0);
    if (byLine !== 0) return byLine;

    const bySummary = compareStrings(
      a.failure.summary ?? "",
      b.failure.summary ?? "",
    );
    if (bySummary !== 0) return bySummary;

    const byTestName = compareStrings(
      a.failure.testName ?? "",
      b.failure.testName ?? "",
    );
    if (byTestName !== 0) return byTestName;

    const byEcosystem = compareStrings(
      a.failure.ecosystem,
      b.failure.ecosystem,
    );
    if (byEcosystem !== 0) return byEcosystem;

    return a.index - b.index;
  });

  return ranked.map((entry) => entry.failure);
}