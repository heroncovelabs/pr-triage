import { describe, expect, it } from "vitest";
import {
  RepoGate,
  aggregateGates,
  type AggregateGate,
  type RepoGate as RepoGateRecord,
} from "../src/multi_repo_release_gate_aggregator.js";

function gate(
  repo: string,
  testsPass: boolean,
  typecheckPass: boolean,
  cleanTree: boolean,
): RepoGateRecord {
  return { repo, testsPass, typecheckPass, cleanTree };
}

const ALL_READY: RepoGateRecord[] = [
  gate("org/web", true, true, true),
  gate("org/api", true, true, true),
  gate("org/cli", true, true, true),
];

const MIXED: RepoGateRecord[] = [
  gate("org/web", true, true, true),
  gate("org/api", false, true, true),
  gate("org/cli", true, true, true),
  gate("org/worker", true, false, true),
  gate("org/docs", true, true, false),
  gate("org/sdk", false, false, false),
];

describe("RepoGate", () => {
  it("builds a gate record with the provided checks", () => {
    expect(RepoGate("org/api", true, false, true)).toEqual({
      repo: "org/api",
      testsPass: true,
      typecheckPass: false,
      cleanTree: true,
    });
  });

  it("trims the repo name", () => {
    expect(RepoGate("  org/web  ", true, true, true).repo).toBe("org/web");
  });

  it("rejects blank repo names", () => {
    expect(() => RepoGate("", true, true, true)).toThrow("blank repo name");
    expect(() => RepoGate("   ", true, true, true)).toThrow("blank repo name");
    expect(() => RepoGate(undefined as unknown as string, true, true, true)).toThrow("blank repo name");
  });

  it("rejects non-boolean check flags", () => {
    expect(() => RepoGate("a", "yes" as unknown as boolean, true, true)).toThrow("non-boolean testsPass");
    expect(() => RepoGate("a", true, 1 as unknown as boolean, true)).toThrow("non-boolean typecheckPass");
    expect(() => RepoGate("a", true, true, null as unknown as boolean)).toThrow("non-boolean cleanTree");
  });
});

describe("aggregateGates", () => {
  it("reports every repo as ready when all checks pass", () => {
    expect(aggregateGates(ALL_READY)).toEqual({
      repoCount: 3,
      readyRepos: ["org/api", "org/cli", "org/web"],
      blockedRepos: [],
      overallReady: true,
    });
  });

  it("reports every repo as blocked when all checks fail", () => {
    const blocked = [
      gate("b", false, false, false),
      gate("a", false, true, true),
      gate("c", true, false, true),
      gate("d", true, true, false),
    ];
    expect(aggregateGates(blocked)).toEqual({
      repoCount: 4,
      readyRepos: [],
      blockedRepos: ["a", "b", "c", "d"],
      overallReady: false,
    });
  });

  it("splits mixed gates into sorted ready and blocked lists", () => {
    expect(aggregateGates(MIXED)).toEqual({
      repoCount: 6,
      readyRepos: ["org/cli", "org/web"],
      blockedRepos: ["org/api", "org/docs", "org/sdk", "org/worker"],
      overallReady: false,
    });
  });

  it("blocks a repo when only tests fail", () => {
    expect(aggregateGates([gate("a", false, true, true)])).toEqual({
      repoCount: 1,
      readyRepos: [],
      blockedRepos: ["a"],
      overallReady: false,
    });
  });

  it("blocks a repo when only typecheck fails", () => {
    expect(aggregateGates([gate("a", true, false, true)])).toEqual({
      repoCount: 1,
      readyRepos: [],
      blockedRepos: ["a"],
      overallReady: false,
    });
  });

  it("blocks a repo when only the working tree is dirty", () => {
    expect(aggregateGates([gate("a", true, true, false)])).toEqual({
      repoCount: 1,
      readyRepos: [],
      blockedRepos: ["a"],
      overallReady: false,
    });
  });

  it("keeps overallReady false when a single repo is blocked among ready ones", () => {
    const result = aggregateGates([gate("a", true, true, true), gate("b", true, true, false)]);
    expect(result.readyRepos).toEqual(["a"]);
    expect(result.blockedRepos).toEqual(["b"]);
    expect(result.overallReady).toBe(false);
  });

  it("returns an empty aggregate with overallReady true for no gates", () => {
    expect(aggregateGates([])).toEqual({
      repoCount: 0,
      readyRepos: [],
      blockedRepos: [],
      overallReady: true,
    });
  });

  it("sorts repos ascending by code unit order", () => {
    const result = aggregateGates([
      gate("zeta", true, true, true),
      gate("alpha", true, true, true),
      gate("Zeta", false, true, true),
      gate("beta-2", false, true, true),
      gate("beta-10", false, true, true),
    ]);
    expect(result.readyRepos).toEqual(["alpha", "zeta"]);
    expect(result.blockedRepos).toEqual(["Zeta", "beta-10", "beta-2"]);
  });

  it("does not depend on gate input order", () => {
    const forward = aggregateGates(MIXED);
    const reversed = aggregateGates([...MIXED].reverse());
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("trims repo names before classifying and sorting", () => {
    const result = aggregateGates([
      gate(" org/web ", false, true, true),
      gate("org/api", true, true, true),
    ]);
    expect(result.readyRepos).toEqual(["org/api"]);
    expect(result.blockedRepos).toEqual(["org/web"]);
    expect(result.repoCount).toBe(2);
  });

  it("does not mutate its input or reuse output arrays", () => {
    const input = MIXED.map((entry) => ({ ...entry }));
    const first = aggregateGates(input);
    const second = aggregateGates(input);
    expect(input).toEqual(MIXED);
    expect(second).toEqual(first);
    expect(second.readyRepos).not.toBe(first.readyRepos);
    expect(second.blockedRepos).not.toBe(first.blockedRepos);
  });

  it("produces the same result across repeated runs", () => {
    const expected: AggregateGate = aggregateGates(MIXED);
    for (let i = 0; i < 5; i += 1) {
      expect(aggregateGates(MIXED)).toEqual(expected);
    }
  });

  it("rejects a non-array input", () => {
    expect(() => aggregateGates(undefined as unknown as RepoGateRecord[])).toThrow("gates must be an array");
    expect(() => aggregateGates(null as unknown as RepoGateRecord[])).toThrow("gates must be an array");
  });

  it("rejects null or non-object gates", () => {
    expect(() => aggregateGates([null as unknown as RepoGateRecord])).toThrow("Gate must be an object");
    expect(() => aggregateGates(["a" as unknown as RepoGateRecord])).toThrow("Gate must be an object");
  });

  it("rejects blank repo names", () => {
    expect(() => aggregateGates([gate("", true, true, true)])).toThrow("blank repo name");
    expect(() => aggregateGates([gate("   ", true, true, true)])).toThrow("blank repo name");
    expect(() => aggregateGates([{ repo: 42, testsPass: true, typecheckPass: true, cleanTree: true } as unknown as RepoGateRecord])).toThrow(
      "blank repo name",
    );
  });

  it("rejects duplicate repo names after trimming", () => {
    expect(() => aggregateGates([gate("org/a", true, true, true), gate(" org/a ", false, true, true)])).toThrow(
      "Duplicate gate for repo org/a",
    );
  });

  it("rejects non-boolean check flags", () => {
    expect(() =>
      aggregateGates([{ repo: "a", testsPass: "true", typecheckPass: true, cleanTree: true } as unknown as RepoGateRecord]),
    ).toThrow("Gate for repo a has a non-boolean testsPass");
    expect(() =>
      aggregateGates([{ repo: "a", testsPass: true, typecheckPass: undefined, cleanTree: true } as unknown as RepoGateRecord]),
    ).toThrow("Gate for repo a has a non-boolean typecheckPass");
    expect(() =>
      aggregateGates([{ repo: "a", testsPass: true, typecheckPass: true, cleanTree: 0 } as unknown as RepoGateRecord]),
    ).toThrow("Gate for repo a has a non-boolean cleanTree");
  });
});
