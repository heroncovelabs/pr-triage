import { describe, expect, it } from "vitest";
import { renderSwarmBatchDigest, type SwarmPrDelivery } from "../src/swarm_batch_digest_md.js";

function delivery(overrides: Partial<SwarmPrDelivery> = {}): SwarmPrDelivery {
  return {
    repo: "acme/widgets",
    prNumber: 1,
    merged: true,
    testsAdded: 3,
    conflicts: 0,
    ...overrides,
  };
}

function repoRows(body: string): string[] {
  return body.split("\n").filter((line) => line.startsWith("| `"));
}

describe("renderSwarmBatchDigest", () => {
  it("renders the full digest for a clean multi-repo batch", () => {
    const body = renderSwarmBatchDigest([
      delivery({ repo: "acme/widgets", prNumber: 12, testsAdded: 4 }),
      delivery({ repo: "acme/api", prNumber: 7, testsAdded: 10 }),
      delivery({ repo: "acme/widgets", prNumber: 13, testsAdded: 2 }),
    ]);
    expect(body).toBe(
      [
        "## Verified Swarm batch digest",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        "| PRs delivered | 3 |",
        "| Repositories | 2 |",
        "| Accepted / merged without repair | 3/3 (100.0%) |",
        "| Tests added | 16 |",
        "| Merge conflicts | ✅ 0 |",
        "",
        "### Per-repo breakdown",
        "",
        "| Repo | PRs | Merged without repair | Tests added | Conflicts |",
        "| --- | --- | --- | --- | --- |",
        "| `acme/api` | 1 | 1/1 (100.0%) | 10 | ✅ 0 |",
        "| `acme/widgets` | 2 | 2/2 (100.0%) | 6 | ✅ 0 |",
        "",
      ].join("\n"),
    );
  });

  it("excludes repaired and unmerged PRs from the clean-merge rate", () => {
    const body = renderSwarmBatchDigest([
      delivery({ prNumber: 1 }),
      delivery({ prNumber: 2, repaired: true }),
      delivery({ prNumber: 3, merged: false }),
    ]);
    expect(body).toContain("| Accepted / merged without repair | 1/3 (33.3%) |");
    expect(repoRows(body)).toEqual(["| `acme/widgets` | 3 | 1/3 (33.3%) | 9 | ✅ 0 |"]);
  });

  it("rounds the rate to one decimal place", () => {
    const body = renderSwarmBatchDigest([
      delivery({ prNumber: 1 }),
      delivery({ prNumber: 2 }),
      delivery({ prNumber: 3, merged: false }),
    ]);
    expect(body).toContain("| Accepted / merged without repair | 2/3 (66.7%) |");
  });

  it("flags conflicts in the summary and the affected repo only", () => {
    const body = renderSwarmBatchDigest([
      delivery({ repo: "acme/a", prNumber: 1, conflicts: 2 }),
      delivery({ repo: "acme/b", prNumber: 1 }),
    ]);
    expect(body).toContain("| Merge conflicts | ⚠️ 2 |");
    expect(repoRows(body)).toEqual([
      "| `acme/a` | 1 | 1/1 (100.0%) | 3 | ⚠️ 2 |",
      "| `acme/b` | 1 | 1/1 (100.0%) | 3 | ✅ 0 |",
    ]);
  });

  it("treats missing test and conflict counts as zero", () => {
    const body = renderSwarmBatchDigest([{ repo: "acme/widgets", prNumber: 5, merged: true }]);
    expect(body).toContain("| Tests added | 0 |");
    expect(body).toContain("| Merge conflicts | ✅ 0 |");
  });

  it("is independent of input order", () => {
    const items = [
      delivery({ repo: "z/repo", prNumber: 2, repaired: true }),
      delivery({ repo: "a/repo", prNumber: 9, testsAdded: 1 }),
      delivery({ repo: "m/repo", prNumber: 4, conflicts: 1 }),
      delivery({ repo: "a/repo", prNumber: 3, merged: false }),
    ];
    const expected = renderSwarmBatchDigest(items);
    expect(renderSwarmBatchDigest([...items].reverse())).toBe(expected);
    expect(renderSwarmBatchDigest([items[2]!, items[0]!, items[3]!, items[1]!])).toBe(expected);
    expect(repoRows(expected).map((row) => row.split(" | ")[0])).toEqual(["| `a/repo`", "| `m/repo`", "| `z/repo`"]);
  });

  it("renders a placeholder for an empty batch", () => {
    expect(renderSwarmBatchDigest([])).toBe("## Verified Swarm batch digest\n\nNo PR deliveries in this batch.\n");
  });

  it("groups repo names after trimming whitespace", () => {
    const body = renderSwarmBatchDigest([
      delivery({ repo: " acme/widgets ", prNumber: 1 }),
      delivery({ repo: "acme/widgets", prNumber: 2 }),
    ]);
    expect(repoRows(body)).toEqual(["| `acme/widgets` | 2 | 2/2 (100.0%) | 6 | ✅ 0 |"]);
  });

  it("never names a model or provider and escapes table-breaking characters", () => {
    const body = renderSwarmBatchDigest([
      delivery({ repo: "openai/claude-3.5-sonnet", prNumber: 1 }),
      delivery({ repo: "acme/x|`y`", prNumber: 2 }),
    ]);
    expect(body).not.toMatch(/openai|claude|sonnet/i);
    expect(repoRows(body)).toEqual([
      "| `` acme/x\\|`y` `` | 1 | 1/1 (100.0%) | 3 | ✅ 0 |",
      "| `[redacted]/[redacted]` | 1 | 1/1 (100.0%) | 3 | ✅ 0 |",
    ]);
  });

  it("rejects duplicate repo/PR pairs", () => {
    expect(() =>
      renderSwarmBatchDigest([delivery({ prNumber: 4 }), delivery({ repo: " acme/widgets", prNumber: 4 })]),
    ).toThrow("Duplicate delivery: acme/widgets#4");
  });

  it("rejects empty repos and invalid PR numbers", () => {
    expect(() => renderSwarmBatchDigest([delivery({ repo: "  " })])).toThrow("Empty repo");
    expect(() => renderSwarmBatchDigest([delivery({ prNumber: 0 })])).toThrow("Invalid PR number");
    expect(() => renderSwarmBatchDigest([delivery({ prNumber: 1.5 })])).toThrow("Invalid PR number");
  });

  it("rejects negative or fractional counts", () => {
    expect(() => renderSwarmBatchDigest([delivery({ testsAdded: -1 })])).toThrow("Invalid testsAdded");
    expect(() => renderSwarmBatchDigest([delivery({ testsAdded: 2.5 })])).toThrow("Invalid testsAdded");
    expect(() => renderSwarmBatchDigest([delivery({ conflicts: Number.NaN })])).toThrow("Invalid conflicts");
  });
});
