import { describe, expect, it } from "vitest";
import {
  buildBatchHarvestManifest,
  buildHarvestManifest,
  type HarvestEntryInput,
} from "../src/batch_harvest_manifest_builder.js";

const BASE = "0123456789abcdef0123456789abcdef01234567";

function entry(overrides: Partial<HarvestEntryInput> = {}): HarvestEntryInput {
  return {
    repository: "acme/widgets",
    branch: "ormas/job-1",
    baseCommit: BASE,
    changedPaths: ["src/a.ts"],
    testStatus: "passed",
    ...overrides,
  };
}

describe("buildBatchHarvestManifest", () => {
  it("returns an empty manifest for no entries", () => {
    expect(buildBatchHarvestManifest([])).toEqual({
      schemaVersion: "1",
      entryCount: 0,
      statusCounts: { passed: 0, failed: 0, skipped: 0, unknown: 0 },
      entries: [],
      duplicates: [],
    });
  });

  it("records every field and a 16-character hex digest", () => {
    const manifest = buildBatchHarvestManifest([entry()]);
    expect(manifest.entryCount).toBe(1);
    const [only] = manifest.entries;
    expect(only).toMatchObject({
      repository: "acme/widgets",
      branch: "ormas/job-1",
      baseCommit: BASE,
      changedPaths: ["src/a.ts"],
      testStatus: "passed",
    });
    expect(only.digest).toMatch(/^[0-9a-f]{16}$/);
  });

  it("orders entries by repository then branch regardless of input order", () => {
    const inputs = [
      entry({ repository: "acme/zeta", branch: "b" }),
      entry({ repository: "acme/alpha", branch: "z" }),
      entry({ repository: "acme/alpha", branch: "a" }),
    ];
    const forward = buildBatchHarvestManifest(inputs);
    const reversed = buildBatchHarvestManifest([...inputs].reverse());
    expect(forward.entries.map((e) => `${e.repository}#${e.branch}`)).toEqual([
      "acme/alpha#a",
      "acme/alpha#z",
      "acme/zeta#b",
    ]);
    expect(reversed).toEqual(forward);
  });

  it("normalizes, dedupes and sorts changed paths", () => {
    const manifest = buildBatchHarvestManifest([
      entry({ changedPaths: ["src\\b.ts", "./src/a.ts", "src//a.ts", " docs/x.md "] }),
    ]);
    expect(manifest.entries[0].changedPaths).toEqual(["docs/x.md", "src/a.ts", "src/b.ts"]);
  });

  it("strips refs/heads/ and lowercases the base commit", () => {
    const manifest = buildBatchHarvestManifest([
      entry({ branch: "refs/heads/feature/x", baseCommit: "ABCDEF1" }),
    ]);
    expect(manifest.entries[0].branch).toBe("feature/x");
    expect(manifest.entries[0].baseCommit).toBe("abcdef1");
  });

  it("gives equivalent entries the same digest and different content a different one", () => {
    const [a] = buildBatchHarvestManifest([entry({ changedPaths: ["b.ts", "a.ts"] })]).entries;
    const [b] = buildBatchHarvestManifest([
      entry({ branch: "refs/heads/ormas/job-1", changedPaths: ["./a.ts", "b.ts", "a.ts"] }),
    ]).entries;
    const [c] = buildBatchHarvestManifest([
      entry({ changedPaths: ["a.ts", "b.ts"], testStatus: "failed" }),
    ]).entries;
    expect(a.digest).toBe(b.digest);
    expect(c.digest).not.toBe(a.digest);
  });

  it("keeps one entry per duplicated branch and reports all digests", () => {
    const inputs = [
      entry({ changedPaths: ["one.ts"] }),
      entry({ branch: "other" }),
      entry({ changedPaths: ["two.ts"] }),
      entry({ branch: "refs/heads/ormas/job-1", changedPaths: ["three.ts"] }),
    ];
    const manifest = buildBatchHarvestManifest(inputs);
    expect(manifest.entryCount).toBe(2);
    expect(manifest.entries.map((e) => e.branch)).toEqual(["ormas/job-1", "other"]);
    expect(manifest.duplicates).toHaveLength(1);
    const [duplicate] = manifest.duplicates;
    expect(duplicate.repository).toBe("acme/widgets");
    expect(duplicate.branch).toBe("ormas/job-1");
    expect(duplicate.digests).toHaveLength(3);
    expect(duplicate.digests).toEqual([...duplicate.digests].sort());
    expect(manifest.entries[0].digest).toBe(duplicate.digests[0]);
    expect(buildBatchHarvestManifest([...inputs].reverse())).toEqual(manifest);
  });

  it("does not treat the same branch in different repositories as a duplicate", () => {
    const manifest = buildBatchHarvestManifest([
      entry({ repository: "acme/one" }),
      entry({ repository: "acme/two" }),
    ]);
    expect(manifest.entryCount).toBe(2);
    expect(manifest.duplicates).toEqual([]);
  });

  it("counts test statuses over kept entries", () => {
    const manifest = buildBatchHarvestManifest([
      entry({ branch: "a", testStatus: "passed" }),
      entry({ branch: "b", testStatus: "failed" }),
      entry({ branch: "c", testStatus: "skipped" }),
      entry({ branch: "d", testStatus: "passed" }),
      entry({ branch: "d", testStatus: "unknown" }),
    ]);
    const total = Object.values(manifest.statusCounts).reduce((sum, n) => sum + n, 0);
    expect(total).toBe(manifest.entryCount);
    expect(manifest.statusCounts.failed).toBe(1);
    expect(manifest.statusCounts.skipped).toBe(1);
  });

  it("allows an entry with no changed paths", () => {
    const manifest = buildBatchHarvestManifest([entry({ changedPaths: [] })]);
    expect(manifest.entries[0].changedPaths).toEqual([]);
  });

  it("does not mutate its input", () => {
    const paths = ["b.ts", "a.ts"];
    const inputs = [entry({ branch: "z", changedPaths: paths }), entry({ branch: "a" })];
    buildBatchHarvestManifest(inputs);
    expect(paths).toEqual(["b.ts", "a.ts"]);
    expect(inputs.map((e) => e.branch)).toEqual(["z", "a"]);
  });

  it.each([
    ["repository", { repository: "  " }, /entry 0: repository/],
    ["branch", { branch: "" }, /entry 0: branch/],
    ["bare ref prefix", { branch: "refs/heads/" }, /entry 0: branch/],
    ["short commit", { baseCommit: "abc12" }, /entry 0: baseCommit/],
    ["non-hex commit", { baseCommit: "xyz1234" }, /entry 0: baseCommit/],
    ["test status", { testStatus: "green" as HarvestEntryInput["testStatus"] }, /entry 0: testStatus/],
    ["blank path", { changedPaths: ["ok.ts", " "] }, /entry 0: changedPaths/],
  ])("rejects an invalid %s", (_name, overrides, message) => {
    expect(() => buildBatchHarvestManifest([entry(overrides)])).toThrow(message);
  });

  it("reports the index of the offending entry", () => {
    expect(() => buildBatchHarvestManifest([entry(), entry({ baseCommit: "nope" })])).toThrow(
      /entry 1: baseCommit/,
    );
  });
});

describe("buildHarvestManifest", () => {
  it("serializes the manifest as pretty JSON with a trailing newline", () => {
    const inputs = [entry({ branch: "b" }), entry({ branch: "a" })];
    const json = buildHarvestManifest(inputs);
    expect(json.endsWith("}\n")).toBe(true);
    expect(JSON.parse(json)).toEqual(buildBatchHarvestManifest(inputs));
    expect(json).toContain('\n  "schemaVersion": "1",');
  });

  it("produces byte-identical output for shuffled input", () => {
    const inputs = [
      entry({ repository: "r/2", branch: "x", changedPaths: ["b", "a"] }),
      entry({ repository: "r/1", branch: "y", testStatus: "failed" }),
      entry({ repository: "r/1", branch: "y", testStatus: "skipped" }),
    ];
    expect(buildHarvestManifest([inputs[2], inputs[0], inputs[1]])).toBe(buildHarvestManifest(inputs));
  });
});
