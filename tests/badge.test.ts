import { describe, expect, it } from "vitest";
import {
  buildTriageShieldJson,
  renderTriageBadgeSvg,
  type ShieldEndpoint,
} from "../src/badge.js";

const PASSING_ENDPOINT: ShieldEndpoint = {
  schemaVersion: 1,
  label: "triage",
  message: "passing",
  color: "brightgreen",
};

const INVALID_COUNTS = [-1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1];

function svgWidth(svg: string): number {
  const match = /<svg\b[^>]*\bwidth="([0-9]+(?:\.[0-9]+)?)"/.exec(svg);
  expect(match, "svg has a numeric width").not.toBeNull();
  return Number(match?.[1]);
}

function svgText(svg: string): string[] {
  return [...svg.matchAll(/>([^<>]*)<\/text>/g)].map((match) => match[1]);
}

describe("buildTriageShieldJson", () => {
  it("returns the exact passing endpoint", () => {
    expect(buildTriageShieldJson("pass", 0)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "passing",
      color: "brightgreen",
    });
  });

  it.each([
    "pass",
    "passed",
    "passing",
    "success",
    "succeeded",
    "  PASS  ",
    "\tPassed\n",
    "pAsSiNg",
    " SUCCESS ",
    "Succeeded\t",
  ])("maps passing alias %s to the passing endpoint", (status) => {
    expect(buildTriageShieldJson(status, 7)).toEqual(PASSING_ENDPOINT);
  });

  it.each([0, 1, 2, 999, Number.MAX_SAFE_INTEGER])(
    "keeps the passing message for valid count %s",
    (count) => {
      expect(buildTriageShieldJson("success", count)).toEqual(PASSING_ENDPOINT);
    },
  );

  it("returns the exact singular failing endpoint", () => {
    expect(buildTriageShieldJson("fail", 1)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "1 failure",
      color: "red",
    });
  });

  it.each([
    "fail",
    "failed",
    "failing",
    "failure",
    "error",
    "  FAIL ",
    "\tFailed\n",
    "fAiLiNg",
    " FAILURE ",
    "Error\t",
  ])("maps failing alias %s to a red failure message", (status) => {
    expect(buildTriageShieldJson(status, 1)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "1 failure",
      color: "red",
    });
  });

  it.each([
    [0, "0 failures"],
    [1, "1 failure"],
    [2, "2 failures"],
    [123, "123 failures"],
  ])("renders count %i as %s", (count, message) => {
    expect(buildTriageShieldJson("failed", count)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message,
      color: "red",
    });
  });

  it("uses the normalized status and count for unknown statuses", () => {
    expect(buildTriageShieldJson("flaky", 3)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "flaky: 3",
      color: "lightgrey",
    });
  });

  it("preserves the case of unknown statuses", () => {
    expect(buildTriageShieldJson("FlAkY", 2).message).toBe("FlAkY: 2");
  });

  it("uses unknown when the status is empty or whitespace only", () => {
    expect(buildTriageShieldJson("", 0)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "unknown: 0",
      color: "lightgrey",
    });
    expect(buildTriageShieldJson(" \n\t  ", 9)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "unknown: 9",
      color: "lightgrey",
    });
  });

  it("collapses interior whitespace and trims unknown statuses", () => {
    expect(buildTriageShieldJson("  Needs\n\tReview   soon  ", 4)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "Needs Review soon: 4",
      color: "lightgrey",
    });
  });

  it("accepts the largest safe integer count", () => {
    expect(buildTriageShieldJson("passing", Number.MAX_SAFE_INTEGER)).toEqual(PASSING_ENDPOINT);
    expect(buildTriageShieldJson("failed", Number.MAX_SAFE_INTEGER)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "9007199254740991 failures",
      color: "red",
    });
    expect(buildTriageShieldJson("flaky", Number.MAX_SAFE_INTEGER)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "flaky: 9007199254740991",
      color: "lightgrey",
    });
  });

  it("returns a fresh deterministic object on every call", () => {
    const first = buildTriageShieldJson("failed", 2);
    const second = buildTriageShieldJson("failed", 2);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    first.message = "tampered";
    expect(second.message).toBe("2 failures");
    expect(buildTriageShieldJson("failed", 2).message).toBe("2 failures");
  });
});

describe("renderTriageBadgeSvg", () => {
  it("renders a standalone one-line shields-style SVG", () => {
    const svg = renderTriageBadgeSvg("pass", 3);
    expect(svg).toContain("<svg");
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    expect(svg).not.toMatch(/[\r\n]/);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('role="img"');
    expect(svg).toContain('height="20"');
    expect(svgWidth(svg)).toBeGreaterThan(0);
    expect(svg).toContain('fill="#555"');
    expect(svg).toContain('fill="#4c1"');
  });

  it("exposes an accessible label, title, and both text panels", () => {
    const svg = renderTriageBadgeSvg("passing", 3);
    const label = /\baria-label="([^"]*)"/.exec(svg)?.[1] ?? "";
    const title = /<title>([^<]*)<\/title>/.exec(svg)?.[1] ?? "";
    expect(label).toContain("triage");
    expect(label).toContain("passing");
    expect(title).toContain("triage");
    expect(title).toContain("passing");
    expect(svgText(svg)).toContain("triage");
    expect(svgText(svg)).toContain("passing");
  });

  it.each([
    ["pass", "#4c1"],
    ["failed", "#e05d44"],
    ["flaky", "#9f9f9f"],
  ])("uses the expected panel fill for %s", (status, fill) => {
    const svg = renderTriageBadgeSvg(status, 3);
    expect(svg).toContain('fill="#555"');
    expect(svg).toContain(`fill="${fill}"`);
  });

  it.each([
    ["pass", 0],
    ["failed", 1],
    ["failed", 9],
    ["flaky", 4],
    ["", 2],
  ])("renders the same message as the JSON endpoint for %s with count %i", (status, count) => {
    const { message } = buildTriageShieldJson(status, count);
    expect(svgText(renderTriageBadgeSvg(status, count))).toContain(message);
  });

  it("renders singular and plural failure messages", () => {
    expect(svgText(renderTriageBadgeSvg("failure", 1))).toContain("1 failure");
    expect(svgText(renderTriageBadgeSvg("failure", 2))).toContain("2 failures");
    expect(svgText(renderTriageBadgeSvg("error", 0))).toContain("0 failures");
  });

  it("renders large valid counts", () => {
    const svg = renderTriageBadgeSvg("failed", Number.MAX_SAFE_INTEGER);
    expect(svgText(svg)).toContain("9007199254740991 failures");
  });

  it("is deterministic across repeated calls and equivalent statuses", () => {
    const first = renderTriageBadgeSvg("flaky", 4);
    expect(renderTriageBadgeSvg("flaky", 4)).toBe(first);
    expect(renderTriageBadgeSvg("pass", 4)).toBe(renderTriageBadgeSvg("passed", 4));
    expect(renderTriageBadgeSvg("fail", 4)).toBe(renderTriageBadgeSvg("error", 4));
  });

  it("derives a stable width from the rendered text", () => {
    const short = renderTriageBadgeSvg("pass", 1);
    const long = renderTriageBadgeSvg("a much longer unknown status", 1);
    expect(svgWidth(long)).toBeGreaterThan(svgWidth(short));
    expect(svgWidth(renderTriageBadgeSvg("a much longer unknown status", 1))).toBe(svgWidth(long));
  });

  it("escapes XML metacharacters in text and attributes", () => {
    const status = `  &<>"'  `;
    expect(buildTriageShieldJson(status, 2)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: `&<>"': 2`,
      color: "lightgrey",
    });

    const svg = renderTriageBadgeSvg(status, 2);
    const message = svgText(svg).find((text) => text.includes(": 2")) ?? "";
    expect(message).toContain("&amp;&lt;&gt;");
    expect(message).toMatch(/&quot;|&#34;/);
    expect(message).toMatch(/&#39;|&apos;/);
    expect(message).not.toContain("<");
    expect(message).not.toContain(">");
    expect(message).not.toContain('"');
    expect(message).not.toContain("'");
    expect(svg).not.toContain(`&<>"': 2`);
  });

  it("escapes hostile markup in attributes without leaving raw tags", () => {
    const status = `  <img src=x onerror="alert(1)">\n  `;
    expect(buildTriageShieldJson(status, 2).message).toBe(`<img src=x onerror="alert(1)">: 2`);

    const svg = renderTriageBadgeSvg(status, 2);
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain('onerror="alert(1)"');
    expect(svg).toMatch(/&lt;img src=x onerror=(&quot;|&#34;)alert\(1\)\1&gt;: 2/);
  });

  it("escapes ampersands first without double-escaping generated entities", () => {
    expect(buildTriageShieldJson("<b>&", 1).message).toBe("<b>&: 1");

    const svg = renderTriageBadgeSvg("<b>&", 1);
    expect(svg).toContain("&lt;b&gt;&amp;: 1");
    expect(svg).not.toContain("&amp;lt;");
    expect(svg).not.toContain("<b>");

    const entitySvg = renderTriageBadgeSvg("&lt;b&gt;", 1);
    expect(entitySvg).toContain("&amp;lt;b&amp;gt;: 1");
    expect(entitySvg).not.toContain("&lt;b&gt;: 1");
  });

  it("collapses multiline unknown statuses consistently in JSON and SVG", () => {
    const status = "  build\n\tfailed\n now  ";
    expect(buildTriageShieldJson(status, 3)).toEqual({
      schemaVersion: 1,
      label: "triage",
      message: "build failed now: 3",
      color: "lightgrey",
    });

    const svg = renderTriageBadgeSvg(status, 3);
    expect(svgText(svg)).toContain("build failed now: 3");
    expect(svg).not.toMatch(/[\r\n]/);
  });
});

describe("count validation", () => {
  it.each(INVALID_COUNTS)("rejects %s with RangeError from both APIs", (count) => {
    expect(() => buildTriageShieldJson("pass", count)).toThrow(RangeError);
    expect(() => renderTriageBadgeSvg("pass", count)).toThrow(RangeError);
    expect(() => buildTriageShieldJson("flaky", count)).toThrow(RangeError);
    expect(() => renderTriageBadgeSvg("flaky", count)).toThrow(RangeError);
  });

  it.each([0, 1, 42, Number.MAX_SAFE_INTEGER])("accepts valid count %s in both APIs", (count) => {
    expect(() => buildTriageShieldJson("pass", count)).not.toThrow();
    expect(() => renderTriageBadgeSvg("pass", count)).not.toThrow();
  });
});