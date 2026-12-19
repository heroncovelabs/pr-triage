// Plans the GitHub PR label changes that bring a pull request in line with
// its triage verdicts.
//
// Zero runtime dependencies. Each verdict owns exactly one label; the planner
// adds the labels of active verdicts and removes the labels of inactive ones.
// Every other label on the PR is human-managed and is never touched, and a
// pinned verdict label (one a maintainer chose to keep) is never removed.
// Label names compare case-insensitively, as on GitHub, and every output list
// is sorted so the same input always yields the same plan.

export const TRIAGE_VERDICTS = [
  "ci-flake",
  "needs-split",
  "security-review",
  "swarm-ready",
  "migration-lock",
] as const;

export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number];

export interface LabelSyncInput {
  /** Labels currently on the pull request. */
  currentLabels: readonly string[];
  /** Verdicts the triage run produced; verdicts not listed are inactive. */
  verdicts: readonly TriageVerdict[];
}

export interface LabelSyncOptions {
  /** Overrides the label name used for a verdict (defaults to the verdict itself). */
  labelNames?: Partial<Record<TriageVerdict, string>>;
  /** Verdict labels that must never be removed, e.g. ones a maintainer applied by hand. */
  pinnedLabels?: readonly string[];
}

export interface LabelSyncPlan {
  /** Labels to add, sorted. */
  add: string[];
  /** Labels to remove, sorted, spelled as they currently appear on the PR. */
  remove: string[];
  /** Human-managed labels left untouched, sorted. */
  preserved: string[];
  /** The full label set after applying the plan, sorted. */
  labels: string[];
  changed: boolean;
}

function labelKey(label: string): string {
  return label.trim().toLowerCase();
}

// Code-point order on the case-folded key keeps sorting locale-independent.
function compareLabels(a: string, b: string): number {
  const ka = labelKey(a);
  const kb = labelKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function sorted(labels: Iterable<string>): string[] {
  return [...labels].sort(compareLabels);
}

function isTriageVerdict(value: string): value is TriageVerdict {
  return (TRIAGE_VERDICTS as readonly string[]).includes(value);
}

/** Maps each verdict to its label name, rejecting blank or duplicate names. */
function resolveLabelNames(
  overrides: Partial<Record<TriageVerdict, string>>,
): Map<TriageVerdict, string> {
  const names = new Map<TriageVerdict, string>();
  const owners = new Map<string, TriageVerdict>();
  for (const verdict of TRIAGE_VERDICTS) {
    const name = (overrides[verdict] ?? verdict).trim();
    if (name === "") throw new Error(`label name for verdict "${verdict}" is empty`);
    const owner = owners.get(labelKey(name));
    if (owner !== undefined) {
      throw new Error(`verdicts "${owner}" and "${verdict}" both map to label "${name}"`);
    }
    owners.set(labelKey(name), verdict);
    names.set(verdict, name);
  }
  return names;
}

/** Computes the label add/remove diff for a pull request from its triage verdicts. */
export function planLabelSync(
  input: LabelSyncInput,
  options: LabelSyncOptions = {},
): LabelSyncPlan {
  const labelNames = resolveLabelNames(options.labelNames ?? {});
  const managedKeys = new Set([...labelNames.values()].map(labelKey));
  const pinnedKeys = new Set((options.pinnedLabels ?? []).map(labelKey));

  const active = new Set<TriageVerdict>();
  for (const verdict of input.verdicts) {
    if (!isTriageVerdict(verdict)) throw new Error(`unknown triage verdict "${String(verdict)}"`);
    active.add(verdict);
  }
  const wantedKeys = new Set([...active].map((verdict) => labelKey(labelNames.get(verdict)!)));

  // First spelling wins when the PR carries case variants of one label.
  const current = new Map<string, string>();
  for (const label of input.currentLabels) {
    const key = labelKey(label);
    if (key !== "" && !current.has(key)) current.set(key, label.trim());
  }

  const add: string[] = [];
  for (const verdict of active) {
    const name = labelNames.get(verdict)!;
    if (!current.has(labelKey(name))) add.push(name);
  }

  const remove: string[] = [];
  const preserved: string[] = [];
  const kept: string[] = [];
  for (const [key, label] of current) {
    if (!managedKeys.has(key)) {
      preserved.push(label);
      kept.push(label);
    } else if (wantedKeys.has(key) || pinnedKeys.has(key)) {
      kept.push(label);
    } else {
      remove.push(label);
    }
  }

  return {
    add: sorted(add),
    remove: sorted(remove),
    preserved: sorted(preserved),
    labels: sorted([...kept, ...add]),
    changed: add.length > 0 || remove.length > 0,
  };
}
