// Extracts structured metadata from a GitHub pull request description:
// linked issues, task-list items, the test plan and breaking-change notices.
//
// This module is intentionally self-contained: it has zero runtime
// dependencies. HTML comments (left behind by PR templates) and fenced code
// blocks are ignored, so template placeholders and example snippets never
// produce metadata. Output depends only on the input text.

export interface PrTaskItem {
  text: string;
  checked: boolean;
  /** 1-based line number in the original body. */
  line: number;
}

export interface PrBodyMetadata {
  /** Issue numbers closed via Fixes/Closes/Resolves #N, ascending and unique. */
  linkedIssues: number[];
  tasks: PrTaskItem[];
  checkedTaskCount: number;
  uncheckedTaskCount: number;
  /** True when a test plan section or label has meaningful content. */
  hasTestPlan: boolean;
  /** Content of the first meaningful test plan; null when absent. */
  testPlan: string | null;
  isBreakingChange: boolean;
  /** Breaking-change notices in body order. */
  breakingChanges: string[];
}

type SectionKind = "testPlan" | "breaking";

interface Section {
  kind: SectionKind;
  /** Heading level that ends the section; 0 for single-line notices. */
  level: number;
  lines: string[];
}

/** Labels such as `**Test plan**` or `Breaking change:` end at any heading. */
const LABEL_LEVEL = 7;

const LINKED_ISSUE = /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::\s*|\s+)#(\d+)(?!\w)/gi;
const TASK_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+(.*))?$/;
const ATX_HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LABEL_LINE = /^\s*(?:\*\*|__)?([A-Za-z][A-Za-z -]*?)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/;
const BOLD_TITLE = /^\s*(?:\*\*|__)([A-Za-z][A-Za-z -]*?)(?:\*\*|__)\s*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const TEST_PLAN_TITLE =
  /^(?:test(?:ing)?[\s-]+plan|testing(?:\s+done)?|how\s+(?:to\s+test|(?:was|has)\s+this\s+been\s+tested|was\s+this\s+tested))$/i;
const BREAKING_TITLE = /^breaking(?:[\s-]+changes?)?$/i;
const BREAKING_TASK = /(?<!\bnon[\s-]?)\bbreaking[\s-]+changes?\b/i;
const PLACEHOLDERS = new Set(["", "none", "n/a", "na", "no", "-", "nothing"]);

/** Replaces HTML comments with blank text, keeping line numbering intact. */
function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, ""));
}

/** Blanks lines inside fenced code blocks, including the fence lines. */
function blankFencedCode(lines: string[]): string[] {
  let fence: string | null = null;
  return lines.map((line) => {
    if (fence === null) {
      const open = FENCE_OPEN.exec(line);
      if (open === null) return line;
      fence = open[1];
      return "";
    }
    const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`);
    if (close.test(line)) fence = null;
    return "";
  });
}

/** Blanks inline code spans so quoted examples are not read as prose. */
function stripInlineCode(text: string): string {
  return text.replace(/`[^`]*`/g, " ");
}

function classifyTitle(title: string): SectionKind | null {
  const cleaned = title.replace(/[\s:?]+$/, "").trim();
  if (TEST_PLAN_TITLE.test(cleaned)) return "testPlan";
  if (BREAKING_TITLE.test(cleaned)) return "breaking";
  return null;
}

/** Returns section content, or null when it is empty or a placeholder like "N/A". */
function meaningfulContent(section: Section): string | null {
  const content = section.lines.join("\n").trim();
  return PLACEHOLDERS.has(content.toLowerCase().replace(/\.$/, "")) ? null : content;
}

/** Parses a pull request Markdown body into structured metadata. */
export function parsePrBody(body: string): PrBodyMetadata {
  const lines = blankFencedCode(stripHtmlComments(body.replace(/\r\n?/g, "\n")).split("\n"));
  const issues = new Set<number>();
  const tasks: PrTaskItem[] = [];
  const sections: Section[] = [];
  let current: Section | null = null;

  const open = (kind: SectionKind, level: number, firstLine = ""): Section => {
    const section: Section = { kind, level, lines: firstLine === "" ? [] : [firstLine] };
    sections.push(section);
    return section;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    for (const match of stripInlineCode(line).matchAll(LINKED_ISSUE)) {
      const issue = Number(match[1]);
      if (issue > 0) issues.add(issue);
    }

    const task = TASK_ITEM.exec(line);
    if (task !== null) {
      const item: PrTaskItem = { text: (task[2] ?? "").trim(), checked: task[1] !== " ", line: lineNo };
      tasks.push(item);
      // A checked "breaking change" box is a notice; an unchecked template box is not.
      if (item.checked && BREAKING_TASK.test(stripInlineCode(item.text))) {
        sections.push({ kind: "breaking", level: 0, lines: [item.text] });
      }
    }

    const heading = ATX_HEADING.exec(line);
    if (heading !== null) {
      const level = heading[1].length;
      if (current !== null && level <= current.level) current = null;
      const kind = classifyTitle(heading[2]);
      if (kind !== null) current = open(kind, level);
      else current?.lines.push(line);
      continue;
    }

    const bold = BOLD_TITLE.exec(line);
    const boldKind = bold === null ? null : classifyTitle(bold[1]);
    if (boldKind !== null) {
      current = open(boldKind, LABEL_LEVEL);
      continue;
    }

    const label = task === null ? LABEL_LINE.exec(line) : null;
    const labelKind = label === null ? null : classifyTitle(label[1]);
    if (label !== null && labelKind !== null) {
      current = open(labelKind, LABEL_LEVEL, label[2].replace(/(?:\*\*|__)\s*$/, "").trim());
      continue;
    }

    current?.lines.push(line);
  }

  let testPlan: string | null = null;
  const breakingChanges: string[] = [];
  for (const section of sections) {
    const content = meaningfulContent(section);
    if (content === null) continue;
    if (section.kind === "testPlan") testPlan ??= content;
    else breakingChanges.push(content);
  }

  const checkedTaskCount = tasks.filter((task) => task.checked).length;
  return {
    linkedIssues: [...issues].sort((a, b) => a - b),
    tasks,
    checkedTaskCount,
    uncheckedTaskCount: tasks.length - checkedTaskCount,
    hasTestPlan: testPlan !== null,
    testPlan,
    isBreakingChange: breakingChanges.length > 0,
    breakingChanges,
  };
}
