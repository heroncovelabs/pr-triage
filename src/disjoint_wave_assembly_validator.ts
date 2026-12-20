// Validates that the waves of a swarm run touch disjoint sets of files, so the
// per-wave PRs of a Subnet Upgrade Compatibility run can be assembled without
// conflicts.
//
// Files are sorted and deduplicated per wave; changes that name the same wave
// are merged. Any path touched by two or more waves is reported as an overlap.
// Output does not depend on input order.

export interface WaveChange {
  wave: string;
  files: readonly string[];
}

export interface ValidationResult {
  // True when no path is touched by more than one wave.
  ok: boolean;
  // Paths touched by two or more waves, sorted.
  overlaps: string[];
  // Wave name to its sorted, deduplicated files; keys are in sorted order.
  waves: Record<string, string[]>;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function validateWaveAssembly(changes: readonly WaveChange[]): ValidationResult {
  const filesByWave = new Map<string, Set<string>>();
  for (const change of changes) {
    const files = filesByWave.get(change.wave) ?? new Set<string>();
    for (const file of change.files) files.add(file);
    filesByWave.set(change.wave, files);
  }

  const waves: Record<string, string[]> = {};
  const waveCountByPath = new Map<string, number>();
  for (const wave of [...filesByWave.keys()].sort(compareStrings)) {
    const files = [...filesByWave.get(wave)!].sort(compareStrings);
    waves[wave] = files;
    for (const file of files) waveCountByPath.set(file, (waveCountByPath.get(file) ?? 0) + 1);
  }

  const overlaps = [...waveCountByPath.entries()]
    .filter(([, count]) => count > 1)
    .map(([path]) => path)
    .sort(compareStrings);

  return { ok: overlaps.length === 0, overlaps, waves };
}
