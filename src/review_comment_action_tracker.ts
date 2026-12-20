// Deterministic extraction of action items from PR review comments.
//
// A review comment becomes an action item when its body contains one of the
// ACTION, TODO or MUST markers as a standalone uppercase word. Each item keeps
// the first marker line (trimmed) and is open or closed according to the
// comment's resolved flag, so callers can track which requests still need work.
//
// This module has zero runtime dependencies, performs no I/O and never mutates
// its inputs. The same input always produces the same output.

export interface ReviewComment {
  id: string;
  /** File path the comment is attached to. */
  path: string;
  body: string;
  resolved: boolean;
}

export type ActionItemStatus = "open" | "closed";

export interface ActionItem {
  id: string;
  path: string;
  /** First body line containing a marker, trimmed. */
  line: string;
  resolved: boolean;
  status: ActionItemStatus;
}

const MARKER_PATTERN = /\b(?:ACTION|TODO|MUST)\b/;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateComment(comment: ReviewComment): void {
  if (typeof comment.id !== "string" || comment.id.length === 0) {
    throw new TypeError("Review comment id must be a non-empty string");
  }
  const id = JSON.stringify(comment.id);
  if (typeof comment.path !== "string") {
    throw new TypeError(`Review comment ${id} path must be a string`);
  }
  if (typeof comment.body !== "string") {
    throw new TypeError(`Review comment ${id} body must be a string`);
  }
  if (typeof comment.resolved !== "boolean") {
    throw new TypeError(`Review comment ${id} resolved must be a boolean`);
  }
}

/**
 * Returns an action item for every comment whose body contains a marker,
 * sorted with open items first, then by ascending path and id. Invalid
 * comments throw a TypeError.
 */
export function extractActionItems(comments: readonly ReviewComment[]): ActionItem[] {
  const items: ActionItem[] = [];
  for (const comment of comments) {
    validateComment(comment);
    const markerLine = comment.body.split(/\r?\n/).find((line) => MARKER_PATTERN.test(line));
    if (markerLine === undefined) continue;
    items.push({
      id: comment.id,
      path: comment.path,
      line: markerLine.trim(),
      resolved: comment.resolved,
      status: comment.resolved ? "closed" : "open",
    });
  }
  return items.sort(
    (a, b) =>
      Number(a.resolved) - Number(b.resolved) ||
      compareCodeUnits(a.path, b.path) ||
      compareCodeUnits(a.id, b.id),
  );
}
