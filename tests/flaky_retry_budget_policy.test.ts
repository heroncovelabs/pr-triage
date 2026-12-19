import { describe, expect, it } from "vitest";
import {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_MAX_ATTEMPTS,
  evaluateRetryBudget,
} from "../src/flaky_retry_budget_policy.js";
import type { RetryAttempt } from "../src/flaky_retry_budget_policy.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

function attempt(n: number, outcome: RetryAttempt["outcome"], timestamp: number, suite?: string): RetryAttempt {
  return suite === undefined ? { attempt: n, outcome, timestamp } : { suite, attempt: n, outcome, timestamp };
}

describe("evaluateRetryBudget: happy paths", () => {
  it("allows a retry for an empty history with the default policy", () => {
    const decision = evaluateRetryBudget([]);
    expect(decision).toEqual({
      allowed: true,
      reason: "RETRY_ALLOWED",
      attemptsUsed: 0,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      attemptsRemaining: DEFAULT_MAX_ATTEMPTS,
      quarantined: false,
      retryAfterMs: 0,
    });
    expect(DEFAULT_MAX_ATTEMPTS).toBe(3);
    expect(DEFAULT_COOLDOWN_MS).toBe(0);
  });

  it("allows a retry after the first failure when nothing is quarantined", () => {
    const decision = evaluateRetryBudget([attempt(1, "fail", 10 * SECOND)]);
    expect(decision).toEqual({
      allowed: true,
      reason: "RETRY_ALLOWED",
      attemptsUsed: 1,
      maxAttempts: 3,
      attemptsRemaining: 2,
      quarantined: false,
      retryAfterMs: 0,
    });
  });

  it("allows a retry when the cooldown window has already elapsed", () => {
    const history = [attempt(1, "fail", 10 * SECOND)];
    const decision = evaluateRetryBudget(history, { cooldownMs: 5 * MINUTE }, 10 * SECOND + 5 * MINUTE);
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe("RETRY_ALLOWED");
    expect(decision.retryAfterMs).toBe(0);
  });

  it("allows a retry once a passing attempt sits after an old failure", () => {
    const history = [
      attempt(1, "fail", 1 * SECOND),
      attempt(2, "pass", 2 * SECOND),
      attempt(3, "fail", 3 * SECOND),
    ];
    // Cooldown is long, but the latest failure is within it -> blocked.
    expect(evaluateRetryBudget(history, { cooldownMs: MINUTE }, 10 * SECOND).allowed).toBe(false);
    // After the cooldown of the latest failure -> allowed.
    const later = evaluateRetryBudget(history, { cooldownMs: MINUTE, maxAttempts: 10 }, 3 * SECOND + MINUTE);
    expect(later.allowed).toBe(true);
    expect(later.attemptsUsed).toBe(3);
    expect(later.attemptsRemaining).toBe(7);
  });

  it("counts skipped attempts towards the budget", () => {
    const history = [attempt(1, "skipped", 0), attempt(2, "fail", SECOND)];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3 });
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsUsed).toBe(2);
    expect(decision.attemptsRemaining).toBe(1);
  });

  it("accepts a generous maxAttempts", () => {
    const history = Array.from({ length: 9 }, (_, i) => attempt(i + 1, "fail", i * SECOND));
    const decision = evaluateRetryBudget(history, { maxAttempts: 10 });
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsRemaining).toBe(1);
  });
});

describe("evaluateRetryBudget: max attempts", () => {
  it("blocks once the attempt budget is spent", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND), attempt(3, "fail", 2 * SECOND)];
    const decision = evaluateRetryBudget(history);
    expect(decision).toEqual({
      allowed: false,
      reason: "MAX_ATTEMPTS_REACHED",
      attemptsUsed: 3,
      maxAttempts: 3,
      attemptsRemaining: 0,
      quarantined: false,
      retryAfterMs: 0,
    });
  });

  it("blocks when the history exceeds the budget", () => {
    const history = Array.from({ length: 5 }, (_, i) => attempt(i + 1, "fail", i * SECOND));
    const decision = evaluateRetryBudget(history, { maxAttempts: 2 });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("MAX_ATTEMPTS_REACHED");
    expect(decision.attemptsUsed).toBe(5);
    expect(decision.attemptsRemaining).toBe(0);
  });

  it("reports the last available retry when exactly one attempt remains", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND)];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3 });
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsRemaining).toBe(1);
  });

  it("prefers the attempt budget over the cooldown reason", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND)];
    const decision = evaluateRetryBudget(history, { maxAttempts: 2, cooldownMs: MINUTE }, SECOND);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("MAX_ATTEMPTS_REACHED");
    expect(decision.retryAfterMs).toBe(0);
  });

  it("only counts the trailing windowSize attempts", () => {
    const history = [
      attempt(1, "fail", 0),
      attempt(2, "fail", SECOND),
      attempt(3, "pass", 2 * SECOND),
      attempt(4, "fail", 3 * SECOND),
    ];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3, windowSize: 2 });
    expect(decision.attemptsUsed).toBe(2);
    expect(decision.attemptsRemaining).toBe(1);
    expect(decision.allowed).toBe(true);
  });

  it("treats windowSize larger than the history as the whole history", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND)];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3, windowSize: 50 });
    expect(decision.attemptsUsed).toBe(2);
    expect(decision.allowed).toBe(true);
  });

  it("ignores old failures that fall outside the window when applying cooldown", () => {
    // The newest 1 attempt is a pass; the old failure is outside the window.
    const history = [attempt(1, "fail", 0), attempt(2, "pass", 100 * MINUTE)];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3, cooldownMs: MINUTE, windowSize: 1 }, 100 * MINUTE);
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsUsed).toBe(1);
  });
});

describe("evaluateRetryBudget: cooldown", () => {
  it("blocks while the cooldown window is still active and reports when it ends", () => {
    const history = [attempt(1, "fail", 10 * SECOND)];
    const decision = evaluateRetryBudget(history, { cooldownMs: MINUTE }, 10 * SECOND + 30 * SECOND);
    expect(decision).toEqual({
      allowed: false,
      reason: "COOLDOWN_ACTIVE",
      attemptsUsed: 1,
      maxAttempts: 3,
      attemptsRemaining: 2,
      quarantined: false,
      retryAfterMs: 10 * SECOND + MINUTE,
    });
  });

  it("treats the exact cooldown boundary as elapsed", () => {
    const history = [attempt(1, "fail", 10 * SECOND)];
    const atBoundary = evaluateRetryBudget(history, { cooldownMs: 5 * SECOND }, 15 * SECOND);
    expect(atBoundary.allowed).toBe(true);
    const justBefore = evaluateRetryBudget(history, { cooldownMs: 5 * SECOND }, 15 * SECOND - 1);
    expect(justBefore.allowed).toBe(false);
    expect(justBefore.retryAfterMs).toBe(15 * SECOND);
  });

  it("defaults the evaluation time to the latest timestamp in history", () => {
    const history = [attempt(1, "fail", 10 * SECOND)];
    // Evaluated at the failure instant: a positive cooldown is still active.
    const active = evaluateRetryBudget(history, { cooldownMs: SECOND });
    expect(active.allowed).toBe(false);
    expect(active.retryAfterMs).toBe(11 * SECOND);
    // Zero cooldown never blocks.
    expect(evaluateRetryBudget(history).allowed).toBe(true);
  });

  it("uses the most recent failure when several are in history", () => {
    const history = [
      attempt(1, "fail", 0),
      attempt(2, "fail", 40 * SECOND),
    ];
    // At 45s the latest failure (40s) is within 10s cooldown even though attempt 1 is old.
    const decision = evaluateRetryBudget(history, { cooldownMs: 10 * SECOND }, 45 * SECOND);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterMs).toBe(50 * SECOND);
  });

  it("ignores failures from a future timestamp relative to now only via cooldown arithmetic", () => {
    // A failure after `now` yields a ready time in the future -> cooldown active.
    const history = [attempt(1, "fail", 20 * SECOND)];
    const decision = evaluateRetryBudget(history, { cooldownMs: SECOND }, 10 * SECOND);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("COOLDOWN_ACTIVE");
    expect(decision.retryAfterMs).toBe(21 * SECOND);
  });
});

describe("evaluateRetryBudget: quarantine flag", () => {
  it("blocks with QUARANTINED even when attempts and cooldown would allow a retry", () => {
    const decision = evaluateRetryBudget([], { quarantine: true });
    expect(decision).toEqual({
      allowed: false,
      reason: "QUARANTINED",
      attemptsUsed: 0,
      maxAttempts: 3,
      attemptsRemaining: 3,
      quarantined: true,
      retryAfterMs: 0,
    });
  });

  it("prefers QUARANTINED over the attempt budget and cooldown", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND)];
    const decision = evaluateRetryBudget(history, { quarantine: true, maxAttempts: 2, cooldownMs: MINUTE }, SECOND);
    expect(decision.reason).toBe("QUARANTINED");
    expect(decision.allowed).toBe(false);
    expect(decision.quarantined).toBe(true);
    expect(decision.attemptsUsed).toBe(2);
    expect(decision.attemptsRemaining).toBe(0);
    expect(decision.retryAfterMs).toBe(0);
  });

  it("reports quarantine false explicitly by default", () => {
    expect(evaluateRetryBudget([], { quarantine: false }).quarantined).toBe(false);
    expect(evaluateRetryBudget([], {}).quarantined).toBe(false);
  });
});

describe("evaluateRetryBudget: suites and history ordering", () => {
  it("isolates history per suite when the policy names a suite", () => {
    const history = [
      attempt(1, "fail", 0, "lint"),
      attempt(2, "fail", SECOND, "lint"),
      attempt(3, "fail", 2 * SECOND, "lint"),
      attempt(1, "fail", 3 * SECOND, "unit"),
    ];
    const unit = evaluateRetryBudget(history, { suite: "unit" });
    expect(unit.allowed).toBe(true);
    expect(unit.attemptsUsed).toBe(1);
    expect(unit.attemptsRemaining).toBe(2);

    const lint = evaluateRetryBudget(history, { suite: "lint" });
    expect(lint.allowed).toBe(false);
    expect(lint.reason).toBe("MAX_ATTEMPTS_REACHED");
    expect(lint.attemptsUsed).toBe(3);
  });

  it("reports the cooldown of the selected suite only", () => {
    const history = [
      attempt(1, "fail", 100 * SECOND, "lint"),
      attempt(1, "fail", 0, "unit"),
    ];
    const decision = evaluateRetryBudget(history, { suite: "unit", cooldownMs: 5 * SECOND }, 10 * SECOND);
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsUsed).toBe(1);
  });

  it("returns an allowed decision for a suite with no recorded attempts", () => {
    const history = [attempt(1, "fail", 0, "lint")];
    const decision = evaluateRetryBudget(history, { suite: "unit", cooldownMs: MINUTE }, 0);
    expect(decision.allowed).toBe(true);
    expect(decision.attemptsUsed).toBe(0);
    expect(decision.attemptsRemaining).toBe(3);
  });

  it("requires an exact, case-sensitive suite match", () => {
    const history = [attempt(1, "fail", 0, "Unit"), attempt(2, "fail", SECOND, "Unit")];
    const decision = evaluateRetryBudget(history, { suite: "unit" });
    expect(decision.attemptsUsed).toBe(0);
  });

  it("counts all attempts when the policy does not name a suite", () => {
    const history = [
      attempt(1, "fail", 0, "lint"),
      attempt(1, "fail", SECOND, "unit"),
      attempt(1, "fail", 2 * SECOND, "e2e"),
    ];
    const decision = evaluateRetryBudget(history, { maxAttempts: 3 });
    expect(decision.attemptsUsed).toBe(3);
    expect(decision.allowed).toBe(false);
  });

  it("is insensitive to the order in which history is supplied", () => {
    const chronological = [
      attempt(1, "fail", 0),
      attempt(2, "fail", 10 * SECOND),
      attempt(3, "fail", 20 * SECOND),
    ];
    const shuffled = [chronological[2], chronological[0], chronological[1]];
    const policy = { maxAttempts: 5, cooldownMs: 15 * SECOND };
    const a = evaluateRetryBudget(chronological, policy, 25 * SECOND);
    const b = evaluateRetryBudget(shuffled, policy, 25 * SECOND);
    expect(b).toEqual(a);
    // Latest failure at 20s -> ready at 35s.
    expect(a.allowed).toBe(false);
    expect(a.retryAfterMs).toBe(35 * SECOND);
  });

  it("breaks timestamp ties by attempt number to find the most recent failure", () => {
    const history = [attempt(2, "fail", SECOND), attempt(1, "pass", SECOND)];
    const decision = evaluateRetryBudget(history, { cooldownMs: 5 * SECOND }, SECOND);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterMs).toBe(6 * SECOND);
  });

  it("does not mutate the supplied history", () => {
    const history = [attempt(3, "fail", 20 * SECOND), attempt(1, "pass", 0), attempt(2, "fail", 10 * SECOND)];
    const snapshot = history.map((entry) => ({ ...entry }));
    evaluateRetryBudget(history, { maxAttempts: 5, cooldownMs: MINUTE }, 25 * SECOND);
    expect(history).toEqual(snapshot);
    expect(history[0].attempt).toBe(3);
  });

  it("is deterministic across repeated calls", () => {
    const history = [attempt(1, "fail", 0), attempt(2, "fail", SECOND)];
    const policy = { maxAttempts: 3, cooldownMs: 30 * SECOND };
    const first = evaluateRetryBudget(history, policy, 21 * SECOND);
    for (let i = 0; i < 5; i += 1) {
      expect(evaluateRetryBudget(history, policy, 21 * SECOND)).toEqual(first);
    }
  });
});

describe("evaluateRetryBudget: validation", () => {
  it("rejects non-positive or non-integer maxAttempts", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => evaluateRetryBudget([], { maxAttempts: bad })).toThrow(RangeError);
    }
  });

  it("rejects negative, NaN or infinite cooldownMs", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, -0.5]) {
      expect(() => evaluateRetryBudget([], { cooldownMs: bad })).toThrow(RangeError);
    }
  });

  it("accepts a zero cooldown", () => {
    expect(evaluateRetryBudget([attempt(1, "fail", 0)], { cooldownMs: 0 }).allowed).toBe(true);
  });

  it("rejects non-positive or non-integer windowSize", () => {
    for (const bad of [0, -3, 2.5, Number.NaN]) {
      expect(() => evaluateRetryBudget([], { windowSize: bad })).toThrow(RangeError);
    }
  });

  it("rejects an empty suite name", () => {
    expect(() => evaluateRetryBudget([], { suite: "" })).toThrow(TypeError);
  });

  it("rejects a non-finite now", () => {
    expect(() => evaluateRetryBudget([], {}, Number.NaN)).toThrow(RangeError);
    expect(() => evaluateRetryBudget([], {}, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("rejects invalid attempts in history", () => {
    expect(() => evaluateRetryBudget([{ attempt: 0, outcome: "fail", timestamp: 0 }])).toThrow(RangeError);
    expect(() => evaluateRetryBudget([{ attempt: 1.5, outcome: "fail", timestamp: 0 }])).toThrow(RangeError);
    expect(() => evaluateRetryBudget([{ attempt: 1, outcome: "fail", timestamp: Number.NaN }])).toThrow(RangeError);
    expect(() =>
      evaluateRetryBudget([{ attempt: 1, outcome: "error" as RetryAttempt["outcome"], timestamp: 0 }]),
    ).toThrow(TypeError);
    expect(() => evaluateRetryBudget([{ suite: "", attempt: 1, outcome: "fail", timestamp: 0 }])).toThrow(TypeError);
  });

  it("rejects a non-boolean quarantine flag", () => {
    expect(() =>
      evaluateRetryBudget([], { quarantine: "yes" as unknown as boolean }),
    ).toThrow(TypeError);
  });
});
