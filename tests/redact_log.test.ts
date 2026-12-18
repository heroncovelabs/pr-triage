import { describe, expect, it } from "vitest";
import { REDACTED, redactCiLog } from "../src/redact_log.js";

// Secret-shaped values are assembled from parts so that no realistic
// credential literal appears in the source.
const GITHUB_PAT = "gh" + "p_" + "a1B2".repeat(9);
const GITHUB_FINE_GRAINED = "github" + "_pat_" + "11ABCDEFG0".repeat(3) + "_" + "xyZ9".repeat(10);
const STRIPE_SECRET = "sk" + "_live_" + "Ab12Cd34".repeat(3);
const STRIPE_RESTRICTED = "rk" + "_test_" + "Zy98Xw76".repeat(3);
const AWS_KEY_ID = "AK" + "IA" + "ABCD".repeat(4);
const AWS_TEMP_KEY_ID = "AS" + "IA" + "WXYZ".repeat(4);
const AWS_SECRET = "wJalr" + "XUtnF".repeat(6) + "Ab/+=";
const PEM_BEGIN = "-----BEGIN " + "RSA PRIVATE KEY-----";
const PEM_END = "-----END " + "RSA PRIVATE KEY-----";

describe("redactCiLog", () => {
  it("leaves clean logs untouched", () => {
    const log = "FAIL tests/foo.test.ts\nExpected 1 to be 2\nhttps://example.com/path?q=1\n";

    expect(redactCiLog(log)).toEqual({ redacted: log, redactionCount: 0 });
  });

  it("handles empty input", () => {
    expect(redactCiLog("")).toEqual({ redacted: "", redactionCount: 0 });
  });

  it("redacts Bearer tokens and keeps the scheme", () => {
    const token = "eyJhbGci" + ".payload-part_1.sig~nature+/==";
    const { redacted, redactionCount } = redactCiLog(`Authorization: Bearer ${token}\n`);

    expect(redacted).toBe(`Authorization: Bearer ${REDACTED}\n`);
    expect(redactionCount).toBe(1);
  });

  it("matches the Bearer scheme case-insensitively", () => {
    expect(redactCiLog("authorization: bearer hunter2").redacted).toBe(
      `authorization: bearer ${REDACTED}`,
    );
  });

  it("redacts classic and fine-grained GitHub tokens", () => {
    const log = `token=${GITHUB_PAT}\nGH_TOKEN: ${GITHUB_FINE_GRAINED}`;
    const { redacted, redactionCount } = redactCiLog(log);

    expect(redacted).toBe(`token=${REDACTED}\nGH_TOKEN: ${REDACTED}`);
    expect(redactionCount).toBe(2);
  });

  it("redacts every GitHub token prefix", () => {
    for (const kind of ["p", "o", "u", "s", "r"]) {
      const token = "gh" + kind + "_" + "Q9w8".repeat(9);
      expect(redactCiLog(`x ${token} y`).redacted).toBe(`x ${REDACTED} y`);
    }
  });

  it("ignores GitHub-like prefixes that are too short to be tokens", () => {
    const log = "see ghp_short and gho_ in docs";

    expect(redactCiLog(log)).toEqual({ redacted: log, redactionCount: 0 });
  });

  it("redacts Stripe secret and restricted keys", () => {
    const { redacted, redactionCount } = redactCiLog(
      `STRIPE_KEY=${STRIPE_SECRET} STRIPE_RK=${STRIPE_RESTRICTED}`,
    );

    expect(redacted).toBe(`STRIPE_KEY=${REDACTED} STRIPE_RK=${REDACTED}`);
    expect(redactionCount).toBe(2);
  });

  it("redacts AWS access key IDs and secret access keys", () => {
    const log = [
      `aws_access_key_id = ${AWS_KEY_ID}`,
      `aws_secret_access_key = ${AWS_SECRET}`,
      `AWS_SESSION_KEY_ID=${AWS_TEMP_KEY_ID}`,
    ].join("\n");
    const { redacted, redactionCount } = redactCiLog(log);

    expect(redacted).toBe(
      [
        `aws_access_key_id = ${REDACTED}`,
        `aws_secret_access_key = ${REDACTED}`,
        `AWS_SESSION_KEY_ID=${REDACTED}`,
      ].join("\n"),
    );
    expect(redactionCount).toBe(3);
  });

  it("keeps quotes around a redacted AWS secret", () => {
    expect(redactCiLog(`AWS_SECRET_ACCESS_KEY: "${AWS_SECRET}"`).redacted).toBe(
      `AWS_SECRET_ACCESS_KEY: "${REDACTED}"`,
    );
  });

  it("does not redact AWS-like identifiers embedded in longer words", () => {
    const log = `X${AWS_KEY_ID}Z`;

    expect(redactCiLog(log)).toEqual({ redacted: log, redactionCount: 0 });
  });

  it("redacts whole private key blocks as one redaction", () => {
    const log = ["before", PEM_BEGIN, "MIIEow" + "IBAAKCAQEA", "line2==", PEM_END, "after"].join("\n");
    const { redacted, redactionCount } = redactCiLog(log);

    expect(redacted).toBe(`before\n${REDACTED}\nafter`);
    expect(redactionCount).toBe(1);
  });

  it("redacts generic and OpenSSH private key blocks", () => {
    const generic = "-----BEGIN " + "PRIVATE KEY-----\nabc\n-----END " + "PRIVATE KEY-----";
    const openssh = "-----BEGIN " + "OPENSSH PRIVATE KEY-----\ndef\n-----END " + "OPENSSH PRIVATE KEY-----";
    const { redacted, redactionCount } = redactCiLog(`${generic}\n${openssh}`);

    expect(redacted).toBe(`${REDACTED}\n${REDACTED}`);
    expect(redactionCount).toBe(2);
  });

  it("redacts an unterminated private key block through the end of the log", () => {
    const { redacted, redactionCount } = redactCiLog(`start\n${PEM_BEGIN}\nMIIEow\ntruncated`);

    expect(redacted).toBe(`start\n${REDACTED}`);
    expect(redactionCount).toBe(1);
  });

  it("leaves public keys and certificates alone", () => {
    const log = "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----";

    expect(redactCiLog(log)).toEqual({ redacted: log, redactionCount: 0 });
  });

  it("redacts URL credentials and keeps the scheme and host", () => {
    const { redacted, redactionCount } = redactCiLog(
      "cloning https://ci-bot:hunter2@git.example.com/org/repo.git\n" +
        "db at postgres://admin:s3cr3t@db.internal:5432/app",
    );

    expect(redacted).toBe(
      `cloning https://${REDACTED}@git.example.com/org/repo.git\n` +
        `db at postgres://${REDACTED}@db.internal:5432/app`,
    );
    expect(redactionCount).toBe(2);
  });

  it("does not treat ports or user-only URLs as credentials", () => {
    const log = "http://localhost:3000/path ssh://git@github.com/org/repo";

    expect(redactCiLog(log)).toEqual({ redacted: log, redactionCount: 0 });
  });

  it("counts a GitHub token inside a URL once", () => {
    const { redacted, redactionCount } = redactCiLog(
      `https://x-access-token:${GITHUB_PAT}@github.com/org/repo`,
    );

    expect(redacted).toBe(`https://${REDACTED}@github.com/org/repo`);
    expect(redactionCount).toBe(1);
  });

  it("counts a GitHub token used as a Bearer token once", () => {
    const { redacted, redactionCount } = redactCiLog(`Bearer ${GITHUB_PAT}`);

    expect(redacted).toBe(`Bearer ${REDACTED}`);
    expect(redactionCount).toBe(1);
  });

  it("counts repeated secrets individually", () => {
    const { redacted, redactionCount } = redactCiLog(`${STRIPE_SECRET}\n${STRIPE_SECRET}`);

    expect(redacted).toBe(`${REDACTED}\n${REDACTED}`);
    expect(redactionCount).toBe(2);
  });

  it("redacts a mixed log and preserves surrounding text", () => {
    const log = [
      "Run actions/checkout@v4",
      `curl -H "Authorization: Bearer hunter2" https://api.example.com`,
      `export GITHUB_TOKEN=${GITHUB_PAT}`,
      "FAIL tests/foo.test.ts > adds",
    ].join("\n");
    const { redacted, redactionCount } = redactCiLog(log);

    expect(redacted).toBe(
      [
        "Run actions/checkout@v4",
        `curl -H "Authorization: Bearer ${REDACTED}" https://api.example.com`,
        `export GITHUB_TOKEN=${REDACTED}`,
        "FAIL tests/foo.test.ts > adds",
      ].join("\n"),
    );
    expect(redactionCount).toBe(2);
  });

  it("is idempotent and deterministic", () => {
    const log = `Bearer hunter2 ${AWS_KEY_ID} https://u:p@h.example ${GITHUB_PAT}`;
    const first = redactCiLog(log);

    expect(redactCiLog(log)).toEqual(first);
    expect(redactCiLog(first.redacted)).toEqual({ redacted: first.redacted, redactionCount: 0 });
  });
});
