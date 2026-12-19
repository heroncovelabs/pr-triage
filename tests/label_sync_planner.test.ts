import { describe, expect, it } from "vitest";
import {
  TRIAGE_VERDICTS,
  planLabelSync,
  type TriageVerdict,
} from "../src/label_sync_planner.js";

describe("planLabelSync", () => {
  it("adds labels for active verdicts on an unlabeled PR", () => {
    const plan = planLabelSync({ currentLabels: [], verdicts: ["swarm-ready", "ci-flake"] });
    expect(plan).toEqual({
      add: ["ci-flake", "swarm-ready"],
      remove: [],
      preserved: [],
      labels: ["ci-flake", "swarm-ready"],
      changed: true,
    });
  });

  it("removes labels of verdicts that are no longer active", () => {
    const plan = planLabelSync({
      currentLabels: ["needs-split", "security-review"],
      verdicts: ["security-review"],
    });
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual(["needs-split"]);
    expect(plan.labels).toEqual(["security-review"]);
    expect(plan.changed).toBe(true);
  });

  it("supports every triage verdict", () => {
    const plan = planLabelSync({ currentLabels: [], verdicts: [...TRIAGE_VERDICTS] });
    expect(plan.add).toEqual([
      "ci-flake",
      "migration-lock",
      "needs-split",
      "security-review",
      "swarm-ready",
    ]);
  });

  it("preserves human-managed labels", () => {
    const plan = planLabelSync({
      currentLabels: ["bug", "ci-flake", "area/parser", "Priority: High"],
      verdicts: ["migration-lock"],
    });
    expect(plan.add).toEqual(["migration-lock"]);
    expect(plan.remove).toEqual(["ci-flake"]);
    expect(plan.preserved).toEqual(["area/parser", "bug", "Priority: High"]);
    expect(plan.labels).toEqual(["area/parser", "bug", "migration-lock", "Priority: High"]);
  });

  it("reports no change when labels already match the verdicts", () => {
    const plan = planLabelSync({
      currentLabels: ["bug", "swarm-ready"],
      verdicts: ["swarm-ready"],
    });
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.changed).toBe(false);
  });

  it("removes every verdict label when no verdicts are active", () => {
    const plan = planLabelSync({
      currentLabels: ["swarm-ready", "needs-split", "wip"],
      verdicts: [],
    });
    expect(plan.remove).toEqual(["needs-split", "swarm-ready"]);
    expect(plan.labels).toEqual(["wip"]);
  });

  it("matches labels case-insensitively and removes them using the PR's spelling", () => {
    const plan = planLabelSync({
      currentLabels: ["CI-Flake", "Needs-Split"],
      verdicts: ["ci-flake"],
    });
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual(["Needs-Split"]);
    expect(plan.labels).toEqual(["CI-Flake"]);
  });

  it("collapses duplicate verdicts and duplicate current labels", () => {
    const plan = planLabelSync({
      currentLabels: ["bug", "BUG", " bug ", "", "  "],
      verdicts: ["ci-flake", "ci-flake"],
    });
    expect(plan.add).toEqual(["ci-flake"]);
    expect(plan.preserved).toEqual(["bug"]);
    expect(plan.labels).toEqual(["bug", "ci-flake"]);
  });

  it("never removes pinned verdict labels", () => {
    const plan = planLabelSync(
      { currentLabels: ["security-review", "needs-split"], verdicts: [] },
      { pinnedLabels: ["Security-Review"] },
    );
    expect(plan.remove).toEqual(["needs-split"]);
    expect(plan.labels).toEqual(["security-review"]);
  });

  it("does not add pinned labels that are absent", () => {
    const plan = planLabelSync(
      { currentLabels: [], verdicts: [] },
      { pinnedLabels: ["security-review"] },
    );
    expect(plan.add).toEqual([]);
    expect(plan.changed).toBe(false);
  });

  it("uses custom label names and treats the default names as human-managed", () => {
    const plan = planLabelSync(
      {
        currentLabels: ["triage/needs-split", "ci-flake"],
        verdicts: ["ci-flake"],
      },
      { labelNames: { "ci-flake": "triage/ci-flake", "needs-split": "triage/needs-split" } },
    );
    expect(plan.add).toEqual(["triage/ci-flake"]);
    expect(plan.remove).toEqual(["triage/needs-split"]);
    expect(plan.preserved).toEqual(["ci-flake"]);
  });

  it("produces identical plans regardless of input order", () => {
    const a = planLabelSync({
      currentLabels: ["zeta", "needs-split", "Alpha", "ci-flake"],
      verdicts: ["swarm-ready", "security-review"],
    });
    const b = planLabelSync({
      currentLabels: ["ci-flake", "Alpha", "needs-split", "zeta"],
      verdicts: ["security-review", "swarm-ready"],
    });
    expect(a).toEqual(b);
    expect(a.remove).toEqual(["ci-flake", "needs-split"]);
    expect(a.labels).toEqual(["Alpha", "security-review", "swarm-ready", "zeta"]);
  });

  it("does not mutate its inputs", () => {
    const currentLabels = ["needs-split", "bug"];
    const verdicts: TriageVerdict[] = ["ci-flake"];
    planLabelSync({ currentLabels, verdicts });
    expect(currentLabels).toEqual(["needs-split", "bug"]);
    expect(verdicts).toEqual(["ci-flake"]);
  });

  it("rejects unknown verdicts", () => {
    expect(() =>
      planLabelSync({ currentLabels: [], verdicts: ["ship-it" as TriageVerdict] }),
    ).toThrow(/unknown triage verdict "ship-it"/);
  });

  it("rejects blank custom label names", () => {
    expect(() =>
      planLabelSync({ currentLabels: [], verdicts: [] }, { labelNames: { "swarm-ready": "  " } }),
    ).toThrow(/label name for verdict "swarm-ready" is empty/);
  });

  it("rejects custom label names that collide case-insensitively", () => {
    expect(() =>
      planLabelSync(
        { currentLabels: [], verdicts: [] },
        { labelNames: { "ci-flake": "Blocked", "migration-lock": "blocked" } },
      ),
    ).toThrow(/both map to label/);
  });
});
