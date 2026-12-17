import { describe, expect, it } from "vitest";
import { correlateFailures } from "../src/correlate.js";
import type { ChangedFile, FailureInput } from "../src/correlate.js";

function failure(id: string, file?: string): FailureInput {
  return { id, file, message: `failure ${id}` };
}

function changed(...paths: string[]): ChangedFile[] {
  return paths.map((path) => ({ path, status: "modified" }));
}

describe("correlateFailures", () => {
  it("classifies a direct path match with score 1.0", () => {
    const [result] = correlateFailures(
      [failure("f1", "src/parsers.ts")],
      changed("src/parsers.ts", "README.md"),
    );

    expect(result).toEqual({
      failureId: "f1",
      matchedFiles: ["src/parsers.ts"],
      score: 1.0,
      relation: "direct",
      reason: "Failure file src/parsers.ts was changed in this PR.",
    });
  });

  it("classifies TypeScript test counterparts in either direction", () => {
    const fromTest = correlateFailures(
      [failure("f1", "tests/foo.test.ts")],
      changed("src/foo.ts"),
    );
    expect(fromTest[0]).toMatchObject({
      relation: "test_counterpart",
      score: 0.85,
      matchedFiles: ["src/foo.ts"],
    });

    const fromSource = correlateFailures(
      [failure("f1", "src/foo.ts")],
      changed("tests/foo.spec.ts"),
    );
    expect(fromSource[0]).toMatchObject({
      relation: "test_counterpart",
      score: 0.85,
      matchedFiles: ["tests/foo.spec.ts"],
    });
  });

  it("classifies Python and Go test counterparts", () => {
    const results = correlateFailures(
      [failure("py", "tests/test_foo.py"), failure("go", "pkg/math_test.go")],
      changed("app/foo.py", "pkg/math.go"),
    );

    expect(results.map((r) => [r.failureId, r.relation, r.matchedFiles])).toEqual([
      ["go", "test_counterpart", ["pkg/math.go"]],
      ["py", "test_counterpart", ["app/foo.py"]],
    ]);
  });

  it("classifies same-directory matches with score 0.5", () => {
    const [result] = correlateFailures(
      [failure("f1", "src/classify.ts")],
      changed("src/parsers.ts", "src/types.ts", "docs/guide.md"),
    );

    expect(result).toMatchObject({
      relation: "same_directory",
      score: 0.5,
      matchedFiles: ["src/parsers.ts", "src/types.ts"],
    });
  });

  it("classifies unrelated failures with score 0 and no matches", () => {
    const results = correlateFailures(
      [failure("f1", "lib/other.ts"), failure("f2")],
      changed("src/foo.ts"),
    );

    expect(results).toEqual([
      {
        failureId: "f1",
        matchedFiles: [],
        score: 0,
        relation: "unrelated",
        reason: "No changed file relates to failure file lib/other.ts.",
      },
      {
        failureId: "f2",
        matchedFiles: [],
        score: 0,
        relation: "unrelated",
        reason: "Failure has no associated file.",
      },
    ]);
  });

  it("prefers the strongest relation when several changed files match", () => {
    const [result] = correlateFailures(
      [failure("f1", "src/foo.ts")],
      changed("src/bar.ts", "tests/foo.test.ts", "src/foo.ts"),
    );

    expect(result.relation).toBe("direct");
    expect(result.matchedFiles).toEqual(["src/foo.ts"]);
  });

  it("normalizes leading ./ and backslashes on both sides", () => {
    const results = correlateFailures(
      [failure("a", ".\\src\\foo.ts"), failure("b", "./tests/foo.test.ts")],
      changed("src\\foo.ts", "./src/foo.ts"),
    );

    expect(results).toEqual([
      expect.objectContaining({
        failureId: "a",
        relation: "direct",
        matchedFiles: ["src/foo.ts"],
      }),
      expect.objectContaining({
        failureId: "b",
        relation: "test_counterpart",
        matchedFiles: ["src/foo.ts"],
      }),
    ]);
  });

  it("handles empty inputs", () => {
    expect(correlateFailures([], [])).toEqual([]);
    expect(correlateFailures([], changed("src/foo.ts"))).toEqual([]);
    expect(correlateFailures([failure("f1", "src/foo.ts")], [])).toEqual([
      {
        failureId: "f1",
        matchedFiles: [],
        score: 0,
        relation: "unrelated",
        reason: "No changed file relates to failure file src/foo.ts.",
      },
    ]);
  });

  it("sorts by score descending, then failureId ascending", () => {
    const results = correlateFailures(
      [
        failure("d", "other/x.ts"),
        failure("c", "src/bar.ts"),
        failure("b", "src/foo.ts"),
        failure("a", "src/foo.ts"),
        failure("e", "tests/foo.test.ts"),
        failure("B", "other/y.ts"),
      ],
      changed("src/foo.ts"),
    );

    expect(results.map((r) => [r.failureId, r.score])).toEqual([
      ["a", 1],
      ["b", 1],
      ["e", 0.85],
      ["c", 0.5],
      ["B", 0],
      ["d", 0],
    ]);
  });

  it("is deterministic regardless of changed file order", () => {
    const failures = [failure("f1", "src/a.ts")];
    const first = correlateFailures(failures, changed("src/c.ts", "src/b.ts"));
    const second = correlateFailures(failures, changed("src/b.ts", "src/c.ts"));

    expect(first).toEqual(second);
    expect(first[0].matchedFiles).toEqual(["src/b.ts", "src/c.ts"]);
  });
});
