import { describe, expect, it } from "vitest";
import { summarizeMatrixRuns } from "../src/matrix_summary.js";
import type { MatrixJob } from "../src/matrix_summary.js";

function job(os: string, node: string, failures: string[] = []): MatrixJob {
  return { matrix: { os, node }, failures };
}

const fullMatrix = (failuresFor: (os: string, node: string) => string[]): MatrixJob[] =>
  ["ubuntu", "windows", "macos"].flatMap((os) =>
    ["18", "20"].map((node) => job(os, node, failuresFor(os, node))),
  );

describe("summarizeMatrixRuns", () => {
  it("returns an empty summary for no jobs", () => {
    expect(summarizeMatrixRuns([])).toEqual({
      totalJobs: 0,
      failedJobs: 0,
      dimensions: {},
      failures: [],
      universal: [],
      dimensionSpecific: [],
      unattributed: [],
    });
  });

  it("reports no failures when every job passes", () => {
    const summary = summarizeMatrixRuns(fullMatrix(() => []));

    expect(summary.totalJobs).toBe(6);
    expect(summary.failedJobs).toBe(0);
    expect(summary.failures).toEqual([]);
    expect(summary.dimensions).toEqual({
      node: ["18", "20"],
      os: ["macos", "ubuntu", "windows"],
    });
  });

  it("classifies a failure present in every job as universal", () => {
    const summary = summarizeMatrixRuns(fullMatrix(() => ["broken"]));

    expect(summary.failures).toEqual([
      { test: "broken", scope: "universal", failedJobs: 6, totalJobs: 6, culprits: [] },
    ]);
    expect(summary.universal).toEqual(["broken"]);
    expect(summary.failedJobs).toBe(6);
  });

  it("attributes an OS-only failure to the os dimension", () => {
    const summary = summarizeMatrixRuns(
      fullMatrix((os) => (os === "windows" ? ["paths"] : [])),
    );

    expect(summary.failures).toEqual([
      {
        test: "paths",
        scope: "dimension_specific",
        failedJobs: 2,
        totalJobs: 6,
        culprits: [{ dimension: "os", values: ["windows"] }],
      },
    ]);
    expect(summary.dimensionSpecific).toEqual(["paths"]);
    expect(summary.failedJobs).toBe(2);
  });

  it("attributes a runtime-only failure to the node dimension", () => {
    const summary = summarizeMatrixRuns(fullMatrix((_os, node) => (node === "18" ? ["fetch"] : [])));

    expect(summary.failures[0].culprits).toEqual([{ dimension: "node", values: ["18"] }]);
    expect(summary.failures[0].scope).toBe("dimension_specific");
  });

  it("lists every failing value of the explaining dimension in sorted order", () => {
    const summary = summarizeMatrixRuns(
      fullMatrix((os) => (os === "ubuntu" ? [] : ["symlinks"])),
    );

    expect(summary.failures[0].culprits).toEqual([
      { dimension: "os", values: ["macos", "windows"] },
    ]);
  });

  it("marks failures that need a combination of dimensions as unattributed", () => {
    const summary = summarizeMatrixRuns(
      fullMatrix((os, node) => (os === "windows" && node === "18" ? ["combo"] : [])),
    );

    expect(summary.failures).toEqual([
      { test: "combo", scope: "unattributed", failedJobs: 1, totalJobs: 6, culprits: [] },
    ]);
    expect(summary.unattributed).toEqual(["combo"]);
  });

  it("reports every dimension that explains a failure when dimensions are correlated", () => {
    const summary = summarizeMatrixRuns([
      { matrix: { os: "windows", shell: "pwsh" }, failures: ["quoting"] },
      { matrix: { os: "ubuntu", shell: "bash" }, failures: [] },
    ]);

    expect(summary.failures[0].culprits).toEqual([
      { dimension: "os", values: ["windows"] },
      { dimension: "shell", values: ["pwsh"] },
    ]);
  });

  it("does not attribute a failure to a dimension some jobs lack", () => {
    const summary = summarizeMatrixRuns([
      { matrix: { os: "ubuntu", experimental: "true" }, failures: ["exp"] },
      { matrix: { os: "ubuntu" }, failures: [] },
    ]);

    expect(summary.dimensions).toEqual({ experimental: ["true"], os: ["ubuntu"] });
    expect(summary.failures[0].scope).toBe("unattributed");
  });

  it("treats a single failing job as universal", () => {
    const summary = summarizeMatrixRuns([job("ubuntu", "20", ["only"])]);

    expect(summary.universal).toEqual(["only"]);
  });

  it("classifies a mix of failures and sorts them by test identifier", () => {
    const summary = summarizeMatrixRuns(
      fullMatrix((os, node) => {
        const failures = ["z-universal"];
        if (os === "macos") failures.push("a-macos");
        if (os === "ubuntu" && node === "20") failures.push("m-combo");
        return failures;
      }),
    );

    expect(summary.failures.map((f) => [f.test, f.scope])).toEqual([
      ["a-macos", "dimension_specific"],
      ["m-combo", "unattributed"],
      ["z-universal", "universal"],
    ]);
    expect(summary.universal).toEqual(["z-universal"]);
    expect(summary.dimensionSpecific).toEqual(["a-macos"]);
    expect(summary.unattributed).toEqual(["m-combo"]);
  });

  it("counts duplicate failures within one job once", () => {
    const summary = summarizeMatrixRuns([
      job("ubuntu", "20", ["dup", "dup"]),
      job("windows", "20"),
    ]);

    expect(summary.failures[0].failedJobs).toBe(1);
  });

  it("is deterministic regardless of job order and does not mutate input", () => {
    const jobs = fullMatrix((os, node) => (os === "windows" ? ["b", "a"] : node === "18" ? ["c"] : []));
    const snapshot = JSON.parse(JSON.stringify(jobs));

    const forward = summarizeMatrixRuns(jobs);
    const reversed = summarizeMatrixRuns([...jobs].reverse());

    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
    expect(jobs).toEqual(snapshot);
  });
});
