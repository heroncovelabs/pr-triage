// Deterministic shields-style triage badge renderer and endpoint payload.
//
// Zero runtime dependencies: the JSON endpoint and the SVG are both derived
// from one shared builder so they always describe the same status.

export interface ShieldEndpoint {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

export type TriageBadgeStatus = "passing" | "failing" | "unknown";

interface TriageBadgeModel {
  status: TriageBadgeStatus;
  endpoint: ShieldEndpoint;
}

const LABEL = "triage";
const PANEL_PADDING = 10;

const PASSING_STATUSES = new Set([
  "pass",
  "passed",
  "passing",
  "success",
  "succeeded",
]);

const FAILING_STATUSES = new Set([
  "fail",
  "failed",
  "failing",
  "failure",
  "error",
]);

// Shields' conventional color names mapped to their badge fill colors.
const STATUS_FILLS: Record<string, string> = {
  brightgreen: "#4c1",
  red: "#e05d44",
  lightgrey: "#9f9f9f",
};

function assertValidCount(count: number): void {
  // Number.isSafeInteger rejects NaN, infinities, fractions, and unsafe values.
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(
      `count must be a non-negative safe integer, received ${String(count)}`,
    );
  }
}

// toLowerCase is locale-independent; toLocaleLowerCase would vary by host.
function classifyStatus(trimmedStatus: string): TriageBadgeStatus {
  const normalized = trimmedStatus.toLowerCase();
  if (PASSING_STATUSES.has(normalized)) return "passing";
  if (FAILING_STATUSES.has(normalized)) return "failing";
  return "unknown";
}

function buildTriageBadgeModel(
  status: string,
  count: number,
): TriageBadgeModel {
  assertValidCount(count);

  const trimmedStatus = status.trim();
  const classification = classifyStatus(trimmedStatus);

  if (classification === "passing") {
    return {
      status: classification,
      endpoint: {
        schemaVersion: 1,
        label: LABEL,
        message: "passing",
        color: "brightgreen",
      },
    };
  }

  if (classification === "failing") {
    return {
      status: classification,
      endpoint: {
        schemaVersion: 1,
        label: LABEL,
        message: count === 1 ? "1 failure" : `${count} failures`,
        color: "red",
      },
    };
  }

  // Unknown statuses use the same collapsed display text in JSON and SVG so
  // the two outputs cannot drift; control/whitespace-only statuses read as
  // "unknown".
  const displayStatus = normalizeForDisplay(trimmedStatus) || "unknown";
  return {
    status: classification,
    endpoint: {
      schemaVersion: 1,
      label: LABEL,
      message: `${displayStatus}: ${count}`,
      color: "lightgrey",
    },
  };
}

export function buildTriageShieldJson(
  status: string,
  count: number,
): ShieldEndpoint {
  return buildTriageBadgeModel(status, count).endpoint;
}

// Collapse whitespace and control characters so hostile status text cannot
// introduce line breaks or raw control bytes into the JSON message or the
// one-line SVG.
function normalizeForDisplay(text: string): string {
  return text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

// Escape '&' first so the entities introduced below are not double-escaped.
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Approximate Verdana 11px advances with integer widths; no font or canvas
// APIs, so geometry is identical on every host.
function measureText(text: string): number {
  let width = 0;
  for (const char of text) {
    if (char === " ") width += 4;
    else if ("ilj.,:;'|![]()".includes(char)) width += 3;
    else if ("mwMW@".includes(char)) width += 9;
    else width += 7;
  }
  return width;
}

function panelWidth(text: string): number {
  return measureText(text) + PANEL_PADDING * 2;
}

export function renderTriageBadgeSvg(status: string, count: number): string {
  const { endpoint } = buildTriageBadgeModel(status, count);
  const message = normalizeForDisplay(endpoint.message);
  const labelWidth = panelWidth(LABEL);
  const messageWidth = panelWidth(message);
  const width = labelWidth + messageWidth;
  const labelCenter = Math.floor(labelWidth / 2);
  const messageCenter = labelWidth + Math.floor(messageWidth / 2);
  const title = `${LABEL}: ${message}`;
  const fill = STATUS_FILLS[endpoint.color] ?? "#9f9f9f";
  const escapedTitle = escapeXml(title);
  const escapedMessage = escapeXml(message);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escapedTitle}"><title>${escapedTitle}</title><g font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle"><rect width="${labelWidth}" height="20" fill="#555"/><rect x="${labelWidth}" width="${messageWidth}" height="20" fill="${fill}"/><g fill="#fff"><text x="${labelCenter}" y="14">${escapeXml(LABEL)}</text><text x="${messageCenter}" y="14">${escapedMessage}</text></g></g></svg>`;
}