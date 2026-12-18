// Deterministic GitHub CODEOWNERS parsing and matching.
//
// Implements the subset of gitignore-style globbing that GitHub supports for
// CODEOWNERS files: `*`, `?`, `**`, leading/trailing slashes, and
// last-match-wins precedence. Negation (`!`) is not supported by GitHub, so
// such lines are skipped. This module has zero runtime dependencies.

export interface CodeownersRule {
  pattern: string;
  owners: string[];
  // 1-based line number in the source CODEOWNERS file.
  line: number;
}

const compiledPatterns = new Map<string, RegExp>();

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function stripComment(line: string): string {
  const match = /\s#/.exec(line);
  return match === null ? line : line.slice(0, match.index);
}

function escapeRegExp(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function globToRegExpSource(glob: string): string {
  let source = "";
  let i = 0;
  while (i < glob.length) {
    const atSegmentStart = i === 0 || glob[i - 1] === "/";
    if (atSegmentStart && glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 3;
    } else if (atSegmentStart && glob.startsWith("**", i) && i + 2 === glob.length) {
      source += ".*";
      i += 2;
    } else if (glob[i] === "*") {
      source += "[^/]*";
      i += 1;
    } else if (glob[i] === "?") {
      source += "[^/]";
      i += 1;
    } else {
      source += escapeRegExp(glob[i]);
      i += 1;
    }
  }
  return source;
}

function compilePattern(pattern: string): RegExp {
  const directoryOnly = pattern.endsWith("/");
  const body = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
  // A slash at the start or in the middle anchors the pattern to the root;
  // otherwise it matches at any depth.
  const anchored = pattern.startsWith("/") || body.includes("/");
  const prefix = anchored ? "^" : "^(?:.*/)?";

  let suffix: string;
  if (directoryOnly) {
    suffix = "/.*$";
  } else if (body === "*" || body.endsWith("/*")) {
    // GitHub: `docs/*` owns files directly in docs/, not in its subdirectories.
    suffix = "$";
  } else {
    // A pattern naming a directory also owns everything beneath it.
    suffix = "(?:/.*)?$";
  }

  return new RegExp(prefix + globToRegExpSource(body) + suffix);
}

function patternRegExp(pattern: string): RegExp {
  let regExp = compiledPatterns.get(pattern);
  if (regExp === undefined) {
    regExp = compilePattern(pattern);
    compiledPatterns.set(pattern, regExp);
  }
  return regExp;
}

export function parseCodeowners(text: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  const lines = text.split(/\r?\n|\r/);

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    // `\#` escapes a pattern that begins with a literal `#`.
    const content = trimmed.startsWith("\\#") ? trimmed.slice(1) : trimmed;
    const tokens = stripComment(content).split(/\s+/).filter((token) => token !== "");

    const [pattern, ...owners] = tokens;
    if (pattern.startsWith("!")) return;

    rules.push({ pattern, owners: [...new Set(owners)], line: index + 1 });
  });

  return rules;
}

export function matchCodeowners(
  filePath: string,
  rules: readonly CodeownersRule[],
): string[] {
  const path = normalizePath(filePath);
  if (path === "") return [];

  for (let i = rules.length - 1; i >= 0; i -= 1) {
    if (patternRegExp(rules[i].pattern).test(path)) {
      return [...rules[i].owners];
    }
  }
  return [];
}
