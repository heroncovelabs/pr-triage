import { describe, expect, it } from "vitest";
import {
  type BatchItem,
  renderAcceptanceReceipt,
  renderReleaseNotes,
} from "../src/client_batch_release_notes.js";

const ITEMS: readonly BatchItem[] = [
  { title: "Widget caching", accepted: true, receiptId: "rcpt-002" },
  { title: "Audit export", accepted: false, receiptId: "rcpt-003" },
  { title: "Accessibility pass", accepted: true, receiptId: "rcpt-001" },
  { title: "Billing retries", accepted: false, receiptId: "rcpt-004" },
];

function section(markdown: string, heading: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`missing heading: ${heading}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== "");
}

describe("renderReleaseNotes", () => {
  it("splits accepted items from open items", () => {
    const markdown = renderReleaseNotes("Spring batch", ITEMS);
    expect(section(markdown, "## Accepted")).toEqual([
      "- Accessibility pass (rcpt-001)",
      "- Widget caching (rcpt-002)",
    ]);
    expect(section(markdown, "## Open items")).toEqual([
      "- Audit export (rcpt-003)",
      "- Billing retries (rcpt-004)",
    ]);
  });

  it("sorts each section by title", () => {
    const reversed: readonly BatchItem[] = [
      { title: "Zebra", accepted: false, receiptId: "r4" },
      { title: "apple", accepted: false, receiptId: "r3" },
      { title: "Middle", accepted: true, receiptId: "r2" },
      { title: "Alpha", accepted: true, receiptId: "r1" },
    ];
    const markdown = renderReleaseNotes("Ordering", reversed);
    expect(section(markdown, "## Accepted")).toEqual([
      "- Alpha (r1)",
      "- Middle (r2)",
    ]);
    // Code-unit ordering puts uppercase titles before lowercase ones.
    expect(section(markdown, "## Open items")).toEqual([
      "- Zebra (r4)",
      "- apple (r3)",
    ]);
  });

  it("lists the batch name as the top heading and keeps the section order", () => {
    const markdown = renderReleaseNotes("Spring batch", ITEMS);
    expect(markdown.startsWith("# Spring batch\n\n## Accepted\n")).toBe(true);
    expect(markdown.indexOf("## Accepted")).toBeLessThan(markdown.indexOf("## Open items"));
  });

  it("renders empty sections with a placeholder", () => {
    expect(renderReleaseNotes("Only open", [{ title: "Draft", accepted: false, receiptId: "r1" }])).toBe(
      "# Only open\n\n## Accepted\n\n_None._\n\n## Open items\n\n- Draft (r1)\n",
    );
    expect(renderReleaseNotes("Only accepted", [{ title: "Shipped", accepted: true, receiptId: "r2" }])).toBe(
      "# Only accepted\n\n## Accepted\n\n- Shipped (r2)\n\n## Open items\n\n_None._\n",
    );
    expect(renderReleaseNotes("Empty batch", [])).toBe(
      "# Empty batch\n\n## Accepted\n\n_None._\n\n## Open items\n\n_None._\n",
    );
  });

  it("is deterministic and independent of input order", () => {
    const first = renderReleaseNotes("Spring batch", ITEMS);
    const second = renderReleaseNotes("Spring batch", [...ITEMS].reverse());
    const shuffled = renderReleaseNotes("Spring batch", [ITEMS[2], ITEMS[0], ITEMS[3], ITEMS[1]]);
    expect(first).toBe(second);
    expect(first).toBe(shuffled);
    expect(first.endsWith("\n")).toBe(true);
    expect(first).toBe(renderReleaseNotes("Spring batch", ITEMS));
  });

  it("does not mutate the input items", () => {
    const items: BatchItem[] = [
      { title: "B", accepted: false, receiptId: "r2" },
      { title: "A", accepted: true, receiptId: "r1" },
    ];
    const snapshot = items.map((item) => ({ ...item }));
    renderReleaseNotes("No mutation", items);
    expect(items).toEqual(snapshot);
  });
});

describe("renderAcceptanceReceipt", () => {
  it("renders the title, accepted state and receipt id as Markdown lines", () => {
    expect(renderAcceptanceReceipt(ITEMS[0])).toBe(
      "## Widget caching\n\n- Accepted: yes\n- Receipt ID: rcpt-002\n",
    );
    expect(renderAcceptanceReceipt(ITEMS[1])).toBe(
      "## Audit export\n\n- Accepted: no\n- Receipt ID: rcpt-003\n",
    );
  });

  it("is deterministic for the same item", () => {
    const item: BatchItem = { title: "Stable item", accepted: true, receiptId: "rcpt-9" };
    expect(renderAcceptanceReceipt(item)).toBe(renderAcceptanceReceipt({ ...item }));
    expect(renderAcceptanceReceipt(item)).toBe(renderAcceptanceReceipt(item));
  });

  it("does not leak extra fields, telemetry or personal names", () => {
    const noisy = {
      title: "Widget caching",
      accepted: true,
      receiptId: "rcpt-7",
      author: "Jane Doe",
      email: "jane.doe@example.com",
      telemetry: "session-token-123",
      internalId: "secret-42",
    } as BatchItem;
    const receipt = renderAcceptanceReceipt(noisy);
    const notes = renderReleaseNotes("Batch", [noisy]);
    for (const output of [receipt, notes]) {
      expect(output).toContain("Widget caching");
      expect(output).toContain("rcpt-7");
      expect(output).not.toContain("Jane Doe");
      expect(output).not.toContain("jane.doe@example.com");
      expect(output).not.toContain("session-token-123");
      expect(output).not.toContain("secret-42");
      expect(output).not.toMatch(/telemetry|author|email|internalId/i);
    }
    expect(receipt).toContain("- Accepted: yes");
  });
});
