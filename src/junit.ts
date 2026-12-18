// Deterministic JUnit XML reader for CI test reports.
//
// Zero runtime dependencies: a small, lenient tokenizer reads just enough XML
// (elements, attributes, text, CDATA, character references) to extract
// <testsuite> and <testcase> results. Comments, processing instructions and
// DOCTYPE declarations are skipped, and malformed input never throws: unclosed
// elements are closed at end of input and stray closing tags are ignored.

import type { FailureFinding } from "./types.js";

export type JunitOutcome = "passed" | "failed" | "error" | "skipped";

export interface JunitTestCase {
  name: string;
  classname: string | null;
  file: string | null;
  line: number | null;
  durationSeconds: number | null;
  outcome: JunitOutcome;
  // `type` attribute of the <failure>/<error> element, when present.
  failureType: string | null;
  // `message` attribute, falling back to the first non-empty line of the body.
  message: string | null;
  // Full trimmed body text (usually a stack trace), when present.
  details: string | null;
}

export interface JunitSuiteResult {
  name: string;
  // Counts are derived from the parsed test cases, not the suite attributes.
  tests: number;
  failures: number;
  errors: number;
  skipped: number;
  durationSeconds: number | null;
  testCases: JunitTestCase[];
}

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

/** Decodes the predefined XML entities and numeric character references; unknown ones are kept verbatim. */
export function unescapeXml(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (entity, body: string) => {
    if (body.startsWith("#")) {
      const codePoint = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    }
    return NAMED_ENTITIES[body] ?? entity;
  });
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    // First occurrence wins, mirroring how duplicate attributes are usually resolved.
    if (!(match[1] in attributes)) attributes[match[1]] = unescapeXml(match[2] ?? match[3]);
  }
  return attributes;
}

// Index of the `>` closing a start tag, skipping any `>` inside quoted attribute values.
function findTagEnd(xml: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < xml.length; i++) {
    const ch = xml[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function skipPast(xml: string, from: number, terminator: string): number {
  const end = xml.indexOf(terminator, from);
  return end === -1 ? xml.length : end + terminator.length;
}

function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: "", attributes: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  const current = (): XmlElement => stack[stack.length - 1];
  let i = 0;

  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      current().text += unescapeXml(xml.slice(i));
      break;
    }
    if (lt > i) current().text += unescapeXml(xml.slice(i, lt));

    if (xml.startsWith("<!--", lt)) {
      i = skipPast(xml, lt + 4, "-->");
    } else if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      current().text += xml.slice(lt + 9, end === -1 ? xml.length : end);
      i = end === -1 ? xml.length : end + 3;
    } else if (xml.startsWith("<?", lt)) {
      i = skipPast(xml, lt + 2, "?>");
    } else if (xml.startsWith("<!", lt)) {
      i = skipPast(xml, lt + 2, ">");
    } else if (xml.startsWith("</", lt)) {
      const end = xml.indexOf(">", lt);
      const name = xml.slice(lt + 2, end === -1 ? xml.length : end).trim();
      const index = stack.map((el) => el.name).lastIndexOf(name);
      if (index > 0) stack.length = index;
      i = end === -1 ? xml.length : end + 1;
    } else {
      const end = findTagEnd(xml, lt + 1);
      if (end === -1) break;
      const body = xml.slice(lt + 1, end);
      const selfClosing = body.endsWith("/");
      const nameMatch = /^[^\s/>]+/.exec(body);
      if (nameMatch !== null) {
        const element: XmlElement = {
          name: nameMatch[0],
          attributes: parseAttributes(body.slice(nameMatch[0].length)),
          children: [],
          text: "",
        };
        current().children.push(element);
        if (!selfClosing) stack.push(element);
      }
      i = end + 1;
    }
  }
  return root;
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function parseDuration(value: string | undefined): number | null {
  // Some reporters emit thousands separators, e.g. time="1,234.5".
  const text = value?.trim().replace(/,/g, "") ?? "";
  if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$|^\.\d+$/.test(text)) return null;
  const seconds = Number(text);
  return Number.isFinite(seconds) ? seconds : null;
}

function parseLine(value: string | undefined): number | null {
  const text = value?.trim() ?? "";
  if (!/^\d+$/.test(text)) return null;
  const line = Number(text);
  return Number.isSafeInteger(line) && line >= 1 ? line : null;
}

function firstChild(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => child.name === name);
}

function toTestCase(element: XmlElement, suiteFile: string | null): JunitTestCase {
  const attrs = element.attributes;
  const failure = firstChild(element, "failure");
  const error = firstChild(element, "error");
  // A failure takes precedence over an error when a reporter emits both.
  const problem = failure ?? error;
  let outcome: JunitOutcome = "passed";
  if (failure !== undefined) outcome = "failed";
  else if (error !== undefined) outcome = "error";
  else if (firstChild(element, "skipped") !== undefined) outcome = "skipped";

  const details = nonEmpty(problem?.text);
  const firstLine = details?.split("\n").find((l) => l.trim() !== "")?.trim() ?? null;

  return {
    name: attrs.name ?? "",
    classname: nonEmpty(attrs.classname),
    file: nonEmpty(attrs.file) ?? suiteFile,
    line: parseLine(attrs.line),
    durationSeconds: parseDuration(attrs.time),
    outcome,
    failureType: nonEmpty(problem?.attributes.type),
    message: problem === undefined ? null : nonEmpty(problem.attributes.message) ?? firstLine,
    details,
  };
}

function toSuite(element: XmlElement): JunitSuiteResult {
  const suiteFile = nonEmpty(element.attributes.file);
  const testCases = element.children
    .filter((child) => child.name === "testcase")
    .map((child) => toTestCase(child, suiteFile));
  const count = (outcome: JunitOutcome) => testCases.filter((tc) => tc.outcome === outcome).length;
  return {
    name: element.attributes.name ?? "",
    tests: testCases.length,
    failures: count("failed"),
    errors: count("error"),
    skipped: count("skipped"),
    durationSeconds: parseDuration(element.attributes.time),
    testCases,
  };
}

// Depth-first, document order, so nested suites follow their parent.
function collectSuites(element: XmlElement, out: JunitSuiteResult[]): JunitSuiteResult[] {
  for (const child of element.children) {
    if (child.name === "testsuite") out.push(toSuite(child));
    collectSuites(child, out);
  }
  return out;
}

/** Parses JUnit XML into suites in document order; input without any <testsuite> yields []. */
export function parseJunitXml(xmlText: string): JunitSuiteResult[] {
  const text = xmlText.charCodeAt(0) === 0xfeff ? xmlText.slice(1) : xmlText;
  return collectSuites(parseXml(text.replace(/\r\n?/g, "\n")), []);
}

function failureSummary(testCase: JunitTestCase): string {
  const message = testCase.message ?? (testCase.outcome === "error" ? "Test error" : "Test failure");
  if (testCase.failureType === null || message.startsWith(testCase.failureType)) return message;
  return `${testCase.failureType}: ${message}`;
}

/** Converts failed and errored test cases into findings, preserving suite and test case order. */
export function junitToFailures(suites: readonly JunitSuiteResult[]): FailureFinding[] {
  const findings: FailureFinding[] = [];
  for (const suite of suites) {
    for (const testCase of suite.testCases) {
      if (testCase.outcome !== "failed" && testCase.outcome !== "error") continue;
      findings.push({
        ecosystem: "unknown",
        file: testCase.file,
        line: testCase.line,
        testName: testCase.classname === null ? testCase.name : `${testCase.classname}.${testCase.name}`,
        summary: failureSummary(testCase),
      });
    }
  }
  return findings;
}
