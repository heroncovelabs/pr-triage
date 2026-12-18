// Deterministic redaction of secrets from CI logs before they are posted as
// PR comments.
//
// Rules run in a fixed order and each match is replaced by a placeholder that
// no later rule can match again, so redaction is idempotent and the count is
// stable. Prefixes that help a reader understand the context (the "Bearer"
// scheme, the URL scheme and host, the AWS config key) are kept. It has zero
// third-party dependencies.

export const REDACTED = "[REDACTED]";

export interface RedactionResult {
  redacted: string;
  redactionCount: number;
}

interface RedactionRule {
  pattern: RegExp;
  // Text kept from the match; the secret itself becomes the placeholder.
  replace: (...groups: string[]) => string;
}

const RULES: readonly RedactionRule[] = [
  // PEM private key blocks. An unterminated block (e.g. a truncated log) is
  // redacted through to the end of the text.
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: () => REDACTED,
  },
  // Credentials embedded in URLs: scheme://user:password@host.
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
    replace: (_match, scheme) => `${scheme}${REDACTED}@`,
  },
  // HTTP Bearer tokens, e.g. "Authorization: Bearer <token>".
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    replace: (_match, prefix) => `${prefix}${REDACTED}`,
  },
  // GitHub personal access, OAuth, app and refresh tokens.
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
    replace: () => REDACTED,
  },
  // Stripe secret, restricted and publishable keys.
  {
    pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
    replace: () => REDACTED,
  },
  // AWS access key IDs (long-term and temporary).
  {
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    replace: () => REDACTED,
  },
  // AWS secret access keys assigned in config files or environment dumps.
  {
    pattern: /\b(aws_secret_access_key\s*[=:]\s*["']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
    replace: (_match, prefix) => `${prefix}${REDACTED}`,
  },
];

export function redactCiLog(rawText: string): RedactionResult {
  let redactionCount = 0;
  const redacted = RULES.reduce(
    (text, rule) =>
      text.replace(rule.pattern, (...args: string[]) => {
        redactionCount += 1;
        return rule.replace(...args);
      }),
    rawText,
  );
  return { redacted, redactionCount };
}
