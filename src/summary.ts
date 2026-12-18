// Deterministic comparison of failing tests between a base and a head CI run.
//
// Failures are identified by test id. Each id is classified as newly
// introduced (fails only on head), resolved (fails only on base) or persistent
// (fails on both). This module has zero runtime dependencies and the same
// input always produces the same output.

export interface RunComparison {
  // Each list holds unique test ids, sorted by code units.
  newlyIntroduced: string[];
  resolved: string[];
  persistent: string[];
  // Concise one-line summary suitable for a PR comment title or log line.
  headline: string;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildHeadline(
  newlyIntroduced: number,
  resolved: number,
  persistent: number,
): string {
  if (newlyIntroduced + resolved + persistent === 0) {
    return "No failures in base or head";
  }
  const noun = newlyIntroduced === 1 ? "failure" : "failures";
  return `${newlyIntroduced} new ${noun}, ${resolved} resolved, ${persistent} persistent`;
}

export function summarizeRunComparison(
  baseFailures: readonly string[],
  headFailures: readonly string[],
): RunComparison {
  const base = new Set(baseFailures);
  const head = new Set(headFailures);

  const newlyIntroduced = [...head].filter((id) => !base.has(id)).sort(compareCodeUnits);
  const resolved = [...base].filter((id) => !head.has(id)).sort(compareCodeUnits);
  const persistent = [...head].filter((id) => base.has(id)).sort(compareCodeUnits);

  return {
    newlyIntroduced,
    resolved,
    persistent,
    headline: buildHeadline(newlyIntroduced.length, resolved.length, persistent.length),
  };
}
