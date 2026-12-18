import { describe, expect, it } from "vitest";
import {
  classifyExitCode,
  normalizeSignalName,
  signalNameFromNumber,
} from "../src/exit_codes.js";

type ExitCodeExplanation = ReturnType<typeof classifyExitCode>;

const CATEGORIES = [
  "success",
  "failure",
  "usage_error",
  "internal_error",
  "no_tests",
  "timeout",
  "docker_error",
  "permission_denied",
  "command_not_found",
  "invalid_exit",
  "oom",
  "segfault",
  "signal",
  "unknown",
] as const;

const CONTEXT_KEYS = ["posix", "linux", "docker", "pytest", "npm"] as const;

const EXPECTED_FIELDS = [
  "code",
  "exitCode",
  "signal",
  "signalNumber",
  "signalSource",
  "category",
  "title",
  "summary",
  "description",
  "likelyCauses",
  "recommendations",
  "retryable",
  "isRetryable",
  "isSuccess",
  "isSignal",
  "isTimeout",
  "isOom",
  "isSegfault",
  "isCommandNotFound",
  "isPermissionDenied",
  "isUsageError",
  "isDockerError",
  "isKnown",
  "tags",
  "contexts",
  "posix",
  "linux",
  "docker",
  "pytest",
  "npm",
  "triageCategory",
] as const;

const BOOLEAN_FIELDS = [
  "retryable",
  "isRetryable",
  "isSuccess",
  "isSignal",
  "isTimeout",
  "isOom",
  "isSegfault",
  "isCommandNotFound",
  "isPermissionDenied",
  "isUsageError",
  "isDockerError",
  "isKnown",
] as const;

const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGABRT: 6,
  SIGKILL: 9,
  SIGSEGV: 11,
  SIGPIPE: 13,
  SIGTERM: 15,
  SIGSYS: 31,
};

const SYSEXITS = [
  [64, "EX_USAGE"],
  [65, "EX_DATAERR"],
  [66, "EX_NOINPUT"],
  [67, "EX_NOUSER"],
  [68, "EX_NOHOST"],
  [69, "EX_UNAVAILABLE"],
  [70, "EX_SOFTWARE"],
  [71, "EX_OSERR"],
  [72, "EX_OSFILE"],
  [73, "EX_CANTCREAT"],
  [74, "EX_IOERR"],
  [75, "EX_TEMPFAIL"],
  [76, "EX_PROTOCOL"],
  [77, "EX_NOPERM"],
  [78, "EX_CONFIG"],
] as const;

const BROAD_CODES = [
  0,
  1,
  2,
  3,
  4,
  5,
  42,
  64,
  65,
  66,
  67,
  68,
  69,
  70,
  71,
  72,
  73,
  74,
  75,
  76,
  77,
  78,
  124,
  125,
  126,
  127,
  128,
  129,
  130,
  131,
  134,
  137,
  139,
  141,
  143,
  159,
  193,
  255,
] as const;

function combinedText(result: ExitCodeExplanation): string {
  return [
    result.title,
    result.summary,
    result.description,
    ...result.likelyCauses,
    ...result.recommendations,
    result.posix,
    result.linux,
    result.docker,
    result.pytest,
    result.npm,
  ].join(" ");
}

function expectValidShape(result: ExitCodeExplanation): void {
  expect(Object.keys(result)).toEqual(
    expect.arrayContaining([...EXPECTED_FIELDS]),
  );
  expect(CATEGORIES).toContain(result.category);
  expect(typeof result.code).toBe("number");
  expect(typeof result.exitCode).toBe("number");
  expect(result.exitCode).toBe(result.code);
  expect(result.isRetryable).toBe(result.retryable);
  expect(result.tags).toContain(result.category);

  for (const field of BOOLEAN_FIELDS) {
    expect(typeof result[field], `${field} must be boolean`).toBe("boolean");
  }

  for (const [field, value] of Object.entries(result)) {
    if (typeof value === "string") {
      expect(value.trim(), `${field} must not be empty`).not.toBe("");
    }
  }

  for (const field of ["likelyCauses", "recommendations", "tags"] as const) {
    expect(Array.isArray(result[field])).toBe(true);
    for (const entry of result[field]) {
      expect(typeof entry).toBe("string");
      expect(entry.trim()).not.toBe("");
    }
  }

  expect(result.contexts).not.toBeNull();
  expect(typeof result.contexts).toBe("object");
  expect(Object.keys(result.contexts)).toEqual(
    expect.arrayContaining([...CONTEXT_KEYS]),
  );
  for (const key of CONTEXT_KEYS) {
    expect(typeof result.contexts[key]).toBe("string");
    expect(result.contexts[key].trim(), `contexts.${key} must not be empty`).not.toBe("");
    expect(typeof result[key]).toBe("string");
    expect(result[key].trim(), `${key} must not be empty`).not.toBe("");
  }

  expect(result.signal === null || typeof result.signal === "string").toBe(true);
  expect(
    result.signalNumber === null || Number.isInteger(result.signalNumber),
  ).toBe(true);
  expect([null, "argument", "exit_code"]).toContain(result.signalSource);
  expect(
    result.triageCategory === null || typeof result.triageCategory === "string",
  ).toBe(true);

  if (result.signal === null) {
    expect(result.signalNumber).toBeNull();
  } else {
    expect(SIGNAL_NUMBERS[result.signal]).toBeDefined();
    expect(result.signalNumber).toBe(SIGNAL_NUMBERS[result.signal]);
  }
}

describe("classifyExitCode", () => {
  describe("ordinary and sysexits codes", () => {
    it("classifies zero as non-retryable success without a signal", () => {
      const result = classifyExitCode(0);

      expectValidShape(result);
      expect(result.code).toBe(0);
      expect(result.exitCode).toBe(0);
      expect(result.category).toBe("success");
      expect(result.signal).toBeNull();
      expect(result.isSuccess).toBe(true);
      expect(result.retryable).toBe(false);
      expect(result.isRetryable).toBe(false);
      expect(result.triageCategory).toBeNull();
    });

    it("classifies one as failure with pytest and npm guidance", () => {
      const result = classifyExitCode(1);

      expectValidShape(result);
      expect(result.category).toBe("failure");
      expect(result.isSuccess).toBe(false);
      expect(result.pytest).toMatch(/tests?\s+(?:have\s+)?failed|test failures?/i);
      expect(result.npm).toMatch(/generic(?:\s+command)?\s+failure|command failed/i);
    });

    it.each([
      [2, "usage_error"],
      [3, "internal_error"],
      [4, "usage_error"],
      [5, "no_tests"],
    ] as const)("classifies exit code %i as %s", (code, category) => {
      const result = classifyExitCode(code);

      expectValidShape(result);
      expect(result.category).toBe(category);
      expect(result.isSuccess).toBe(false);
    });

    it.each([
      [64, "usage_error"],
      [65, "failure"],
      [69, "failure"],
      [70, "internal_error"],
      [77, "permission_denied"],
      [78, "usage_error"],
    ] as const)("classifies sysexits code %i as %s", (code, category) => {
      const result = classifyExitCode(code);

      expectValidShape(result);
      expect(result.category).toBe(category);
    });

    it.each(SYSEXITS)(
      "tags sysexits code %i with its EX_* name",
      (code, exName) => {
        const result = classifyExitCode(code);

        expectValidShape(result);
        expect(result.tags).toContain("sysexits");
        expect(result.tags).toContain(exName);
      },
    );
  });

  describe("shell and runtime conventions", () => {
    it("classifies 124 as a retryable timeout", () => {
      const result = classifyExitCode(124);

      expectValidShape(result);
      expect(result.category).toBe("timeout");
      expect(result.isTimeout).toBe(true);
      expect(result.retryable).toBe(true);
      expect(result.isRetryable).toBe(true);
      expect(result.signal).toBeNull();
    });

    it("classifies 125 as a Docker error", () => {
      const result = classifyExitCode(125);

      expectValidShape(result);
      expect(result.category).toBe("docker_error");
      expect(result.isDockerError).toBe(true);
    });

    it("classifies 126 as permission denied with actionable text", () => {
      const result = classifyExitCode(126);

      expectValidShape(result);
      expect(result.category).toBe("permission_denied");
      expect(result.isPermissionDenied).toBe(true);
      expect(combinedText(result)).toMatch(
        /permission|cannot execute|not executable/i,
      );
    });

    it("classifies 127 as command not found", () => {
      const result = classifyExitCode(127);

      expectValidShape(result);
      expect(result.category).toBe("command_not_found");
      expect(result.isCommandNotFound).toBe(true);
      expect(combinedText(result)).toMatch(/command not found/i);
    });

    it("classifies 128 as an invalid exit", () => {
      const result = classifyExitCode(128);

      expectValidShape(result);
      expect(result.category).toBe("invalid_exit");
      expect(result.isSuccess).toBe(false);
    });

    it("classifies 130 as SIGINT interruption", () => {
      const result = classifyExitCode(130);

      expectValidShape(result);
      expect(result.category).toBe("signal");
      expect(result.signal).toBe("SIGINT");
      expect(result.signalNumber).toBe(2);
      expect(result.signalSource).toBe("exit_code");
      expect(result.isSignal).toBe(true);
      expect(result.title).toMatch(/Interrupted/i);
    });

    it("classifies 137 as a non-retryable out-of-memory SIGKILL", () => {
      const result = classifyExitCode(137);

      expectValidShape(result);
      expect(result.category).toBe("oom");
      expect(result.isOom).toBe(true);
      expect(result.signal).toBe("SIGKILL");
      expect(result.signalNumber).toBe(9);
      expect(result.signalSource).toBe("exit_code");
      expect(result.retryable).toBe(false);
      expect(result.isRetryable).toBe(false);
      expect(combinedText(result)).toMatch(/out of memory|oom|memory limit/i);
    });

    it("classifies 139 as a SIGSEGV segmentation fault", () => {
      const result = classifyExitCode(139);

      expectValidShape(result);
      expect(result.category).toBe("segfault");
      expect(result.isSegfault).toBe(true);
      expect(result.signal).toBe("SIGSEGV");
      expect(result.signalNumber).toBe(11);
      expect(result.signalSource).toBe("exit_code");
      expect(combinedText(result)).toMatch(/segmentation fault|SIGSEGV/i);
    });

    it("classifies 143 as SIGTERM termination", () => {
      const result = classifyExitCode(143);

      expectValidShape(result);
      expect(result.category).toBe("signal");
      expect(result.signal).toBe("SIGTERM");
      expect(result.signalNumber).toBe(15);
      expect(result.signalSource).toBe("exit_code");
      expect(result.title).toMatch(/Terminated/i);
    });

    it.each([
      [129, "SIGHUP", 1],
      [131, "SIGQUIT", 3],
      [134, "SIGABRT", 6],
      [141, "SIGPIPE", 13],
      [159, "SIGSYS", 31],
    ] as const)(
      "decodes generic 128+n exit code %i as %s/%i",
      (code, signal, signalNumber) => {
        const result = classifyExitCode(code);

        expectValidShape(result);
        expect(result.category).toBe("signal");
        expect(result.signal).toBe(signal);
        expect(result.signalNumber).toBe(signalNumber);
        expect(result.signalSource).toBe("exit_code");
        expect(result.isSignal).toBe(true);
      },
    );

    it.each([42, 255, 193])(
      "classifies unrecognized exit code %i as unknown",
      (code) => {
        const result = classifyExitCode(code);

        expectValidShape(result);
        expect(result.category).toBe("unknown");
        expect(result.isKnown).toBe(false);
        expect(result.isSuccess).toBe(false);
        expect(result.description).toContain(String(code));
      },
    );

    it.each([
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["-1", -1],
      ["256", 256],
      ["1.5", 1.5],
    ] as const)("handles invalid numeric input %s without throwing", (_label, code) => {
      const classify = () => classifyExitCode(code);

      expect(classify).not.toThrow();
      const result = classify();
      expectValidShape(result);
      expect(result.category).toBe("unknown");
      expect(result.isKnown).toBe(false);
      expect(result.isSuccess).toBe(false);
      expect(result.description).toContain(String(code));
    });
  });

  describe("explicit signals", () => {
    it("prefers an explicit SIGTERM argument as the signal source", () => {
      const result = classifyExitCode(143, "SIGTERM");

      expectValidShape(result);
      expect(result.category).toBe("signal");
      expect(result.signal).toBe("SIGTERM");
      expect(result.signalNumber).toBe(15);
      expect(result.signalSource).toBe("argument");
    });

    it("treats an explicit signal on exit zero as non-success", () => {
      const result = classifyExitCode(0, "SIGTERM");

      expectValidShape(result);
      expect(result.category).toBe("signal");
      expect(result.signal).toBe("SIGTERM");
      expect(result.signalSource).toBe("argument");
      expect(result.isSuccess).toBe(false);
      expect(result.isSignal).toBe(true);
    });

    it("retains the OOM category for 137 with explicit SIGKILL", () => {
      const result = classifyExitCode(137, "SIGKILL");

      expectValidShape(result);
      expect(result.category).toBe("oom");
      expect(result.isOom).toBe(true);
      expect(result.signal).toBe("SIGKILL");
      expect(result.signalNumber).toBe(9);
      expect(result.signalSource).toBe("argument");
    });

    it("classifies explicit SIGSEGV as a segfault even for exit one", () => {
      const result = classifyExitCode(1, "SIGSEGV");

      expectValidShape(result);
      expect(result.category).toBe("segfault");
      expect(result.isSegfault).toBe(true);
      expect(result.signal).toBe("SIGSEGV");
      expect(result.signalNumber).toBe(11);
      expect(result.signalSource).toBe("argument");
    });

    it("ignores an invalid signal while tagging it and preserving code meaning", () => {
      const result = classifyExitCode(1, "bogus");

      expectValidShape(result);
      expect(result.category).toBe("failure");
      expect(result.signal).toBeNull();
      expect(result.tags).toContain("invalid_signal");
    });
  });

  describe("determinism and isolation", () => {
    it("returns deeply equal results for repeated identical calls", () => {
      expect(classifyExitCode(137)).toEqual(classifyExitCode(137));
      expect(classifyExitCode(1, "SIGSEGV")).toEqual(
        classifyExitCode(1, "SIGSEGV"),
      );
    });

    it("does not leak explicit signal arguments into later calls", () => {
      const failureBaseline = classifyExitCode(1);
      classifyExitCode(1, "SIGSEGV");
      expect(classifyExitCode(1)).toEqual(failureBaseline);

      const successBaseline = classifyExitCode(0);
      classifyExitCode(0, "SIGTERM");
      expect(classifyExitCode(0)).toEqual(successBaseline);
    });

    it("returns independent result objects and tags arrays", () => {
      const first = classifyExitCode(64);
      const second = classifyExitCode(64);

      expect(first).not.toBe(second);
      expect(first.tags).not.toBe(second.tags);
      first.tags.push("mutation_probe");
      expect(second.tags).not.toContain("mutation_probe");
      expect(classifyExitCode(64).tags).not.toContain("mutation_probe");
    });
  });
});

describe("normalizeSignalName", () => {
  it.each([
    ["sigkill", "SIGKILL"],
    ["kill", "SIGKILL"],
    ["9", "SIGKILL"],
    ["SIGTERM", "SIGTERM"],
    ["term", "SIGTERM"],
    ["bogus", null],
    ["", null],
    ["99", null],
  ] as const)("normalizes %j to %j", (signal, expected) => {
    expect(normalizeSignalName(signal)).toBe(expected);
  });
});

describe("signalNameFromNumber", () => {
  it.each([
    [9, "SIGKILL"],
    [11, "SIGSEGV"],
    [0, null],
    [65, null],
  ] as const)("maps signal number %i to %j", (signalNumber, expected) => {
    expect(signalNameFromNumber(signalNumber)).toBe(expected);
  });
});

describe("ExitCodeExplanation shape", () => {
  it.each(BROAD_CODES)(
    "returns an allowed category and valid invariants for code %i",
    (code) => {
      const result = classifyExitCode(code);

      expect(CATEGORIES).toContain(result.category);
      expectValidShape(result);
      expect(result.code).toBe(code);
      expect(result.exitCode).toBe(code);
    },
  );
});
