import type { Root, RootContent } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * A report is split into small blocks (a heading, a paragraph, one list item,
 * a table). Each block gets an id like "B7". The Q&A agent names the blocks that
 * hold an answer, and the preview highlights exactly those blocks.
 */
export type Block = {
  id: string;
  /** The block's own Markdown, so it can be rendered on its own. */
  md: string;
  /** Plain text, sent to the Q&A agent. */
  text: string;
  /** Where the block starts in the full report (character offset). */
  start: number;
  kind: "heading" | "paragraph" | "item" | "table" | "diagram" | "other";
  /** For diagram blocks: the JSON spec inside the code block. */
  code?: string;
};

const parser = unified().use(remarkParse).use(remarkGfm);

export function parseMarkdown(md: string): Root {
  return parser.parse(md) as Root;
}

export function splitBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const push = (node: RootContent, kind: Block["kind"], prefix = "") => {
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? start;
    const raw = md.slice(start, end);
    if (!raw.trim()) return;
    blocks.push({ id: `B${blocks.length + 1}`, md: prefix + raw, text: toString(node), start, kind });
  };

  for (const node of parseMarkdown(md).children) {
    if (node.type === "list") {
      // One block per list item, so a highlight can point at a single finding.
      // The item's own source starts at its content, so the marker is added back.
      node.children.forEach((item, i) => {
        const marker = node.ordered ? `${(node.start ?? 1) + i}. ` : "- ";
        const first = item.children[0];
        const contentStart = first?.position?.start.offset ?? item.position?.start.offset ?? 0;
        const end = item.position?.end.offset ?? contentStart;
        const raw = md.slice(contentStart, end);
        if (!raw.trim()) return;
        blocks.push({ id: `B${blocks.length + 1}`, md: marker + raw, text: toString(item), start: item.position?.start.offset ?? 0, kind: "item" });
      });
    } else if (node.type === "heading") push(node, "heading");
    else if (node.type === "paragraph") push(node, "paragraph");
    else if (node.type === "table") push(node, "table");
    else if (node.type === "code" && node.lang === "diagram") {
      push(node, "diagram");
      const last = blocks[blocks.length - 1];
      if (last?.kind === "diagram") {
        last.code = node.value;
        last.text = "[Block diagram] " + node.value;
      }
    }
    else push(node, "other");
  }
  return blocks;
}

/**
 * Add a new subsection to the report under "Additional Findings" (created if
 * needed, just before References) and list its new sources under References.
 * Returns the new report and the character range of the inserted text.
 */
export function addToReport(
  report: string,
  heading: string,
  body: string,
  sources: { title: string; url: string }[],
): { report: string; from: number; to: number } {
  const refMatch = /^##\s+References\s*$/im.exec(report);
  const hasSection = /^##\s+(\d+\.\s*)?Additional Findings\s*$/im.test(report);
  const insertAt = refMatch ? refMatch.index : report.length;
  const block = `${hasSection ? "" : "## Additional Findings\n\n"}### ${heading.trim()}\n\n${body.trim()}\n\n`;
  const before = report.slice(0, insertAt).replace(/\s*$/, "\n\n");
  let after = report.slice(insertAt);

  const newRefs = sources.filter((s) => !report.includes(s.url));
  if (newRefs.length) {
    const numbers = [...after.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
    let n = numbers.length ? Math.max(...numbers) : 0;
    const lines = newRefs.map((s) => `${++n}. [${s.title.replace(/[[\]]/g, "")}](${s.url})`).join("\n");
    after = after ? `${after.replace(/\s*$/, "")}\n${lines}\n` : `## References\n\n${lines}\n`;
  }
  return { report: before + block + after, from: before.length, to: before.length + block.length };
}
