import { describe, expect, it } from "vitest";
import {
  type CiFailure,
  classifyFailure,
  clusterFailures,
} from "../src/ci_failure_root_cause_clusterer.js";

describe("classifyFailure", () => {
  it("maps lint tool output and ESLint rule ids to lint", () => {
    expect(classifyFailure("ESLint found 3 problems")).toBe("lint");
    expect(classifyFailure("[warn] src/a.ts Code style issues found. Run Prettier.")).toBe("lint");
    expect(
      classifyFailure("  3:7  error  'x' is assigned a value but never used  no-unused-vars"),
    ).toBe("lint");
    expect(
      classifyFailure("  1:1  warning  Unexpected any  @typescript-eslint/no-explicit-any"),
    ).toBe("lint");
  });

  it("maps TypeScript error codes to type", () => {
    expect(
      classifyFailure("src/a.ts(4,3): error TS2322: Type 'string' is not assignable to type 'number'."),
    ).toBe("type");
    expect(classifyFailure("error TS18048: 'x' is possibly 'undefined'.")).toBe("type");
  });

  it("maps assertion and test-failed text to unit", () => {
    expect(classifyFailure("AssertionError: expected 1 to equal 2")).toBe("unit");
    expect(classifyFailure("Tests failed: 2 of 40")).toBe("unit");
    expect(classifyFailure("test-failed: tests/foo.test.ts")).toBe("unit");
    expect(classifyFailure("Expected 1 to be 2")).toBe("unit");
    expect(classifyFailure("FAIL tests/foo.test.ts > adds numbers")).toBe("unit");
  });

  it("maps timeout and network text to env", () => {
    expect(classifyFailure("The job exceeded the maximum time: timed out after 60m")).toBe("env");
    expect(classifyFailure("Request timeout while downloading artifact")).toBe("env");
    expect(classifyFailure("connect ECONNREFUSED 127.0.0.1:5432")).toBe("env");
    expect(classifyFailure("getaddrinfo ENOTFOUND registry.npmjs.org")).toBe("env");
    expect(classifyFailure("Network is unreachable")).toBe("env");
    expect(classifyFailure("Error: socket hang up")).toBe("env");
  });

  it("falls back to unknown when no rule matches", () => {
    expect(classifyFailure("Segmentation fault (core dumped)")).toBe("unknown");
    expect(classifyFailure("")).toBe("unknown");
  });

  it("applies rules in lint, type, unit, env precedence", () => {
    expect(classifyFailure("eslint crashed with TS2307")).toBe("lint");
    expect(classifyFailure("error TS2345 in assertion helper")).toBe("type");
    expect(classifyFailure("AssertionError after network retry")).toBe("unit");
  });

  it("does not treat TS-like tokens without a full code as type errors", () => {
    expect(classifyFailure("TS12 is not a code")).toBe("unknown");
  });
});

describe("clusterFailures", () => {
  it("returns an empty array for empty input", () => {
    expect(clusterFailures([])).toEqual([]);
  });

  it("groups every cause with counts and unique sorted job lists", () => {
    const failures: CiFailure[] = [
      { job: "unit-node20", logLine: "AssertionError: expected 1 to equal 2" },
      { job: "lint", logLine: "  3:7  error  'x' is unused  no-unused-vars" },
      { job: "unit-node18", logLine: "Tests failed: 1 of 10" },
      { job: "unit-node20", logLine: "FAIL tests/b.test.ts" },
      { job: "typecheck", logLine: "error TS2322: Type 'string' is not assignable" },
      { job: "e2e", logLine: "connect ETIMEDOUT 10.0.0.1:443" },
      { job: "deploy", logLine: "Segmentation fault" },
      { job: "build", logLine: "network error fetching dependencies" },
    ];

    expect(clusterFailures(failures)).toEqual([
      { cause: "unit", count: 3, jobs: ["unit-node18", "unit-node20"] },
      { cause: "env", count: 2, jobs: ["build", "e2e"] },
      { cause: "lint", count: 1, jobs: ["lint"] },
      { cause: "type", count: 1, jobs: ["typecheck"] },
      { cause: "unknown", count: 1, jobs: ["deploy"] },
    ]);
  });

  it("breaks count ties by ascending cause name", () => {
    const result = clusterFailures([
      { job: "z", logLine: "something odd" },
      { job: "y", logLine: "timed out" },
      { job: "x", logLine: "error TS2304: Cannot find name 'foo'." },
      { job: "w", logLine: "assertion failed" },
      { job: "v", logLine: "eslint: 1 error" },
    ]);
    expect(result.map((c) => c.cause)).toEqual(["env", "lint", "type", "unit", "unknown"]);
  });

  it("counts duplicate jobs but lists them once", () => {
    const result = clusterFailures([
      { job: "b", logLine: "timeout" },
      { job: "a", logLine: "timeout" },
      { job: "b", logLine: "ECONNRESET" },
    ]);
    expect(result).toEqual([{ cause: "env", count: 3, jobs: ["a", "b"] }]);
  });

  it("is deterministic regardless of input order", () => {
    const failures: CiFailure[] = [
      { job: "a", logLine: "TS2322" },
      { job: "b", logLine: "lint failed" },
      { job: "c", logLine: "TS7006" },
      { job: "d", logLine: "network down" },
    ];
    expect(clusterFailures([...failures].reverse())).toEqual(clusterFailures(failures));
  });

  it("does not mutate its input", () => {
    const failures: CiFailure[] = [
      { job: "b", logLine: "timeout" },
      { job: "a", logLine: "timeout" },
    ];
    const snapshot = structuredClone(failures);
    clusterFailures(failures);
    expect(failures).toEqual(snapshot);
  });

  it("rejects non-array input", () => {
    expect(() => clusterFailures(null as unknown as CiFailure[])).toThrow(TypeError);
  });

  it("rejects entries without string job and logLine", () => {
    expect(() =>
      clusterFailures([{ job: "a", logLine: 42 } as unknown as CiFailure]),
    ).toThrow("failure at index 0 must have string job and logLine");
    expect(() => clusterFailures([null as unknown as CiFailure])).toThrow(TypeError);
  });
});
