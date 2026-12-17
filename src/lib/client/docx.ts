import type { PhrasingContent, RootContent, Table as MdTable } from "mdast";
import { toString } from "mdast-util-to-string";
import { parseMarkdown } from "./blocks";
import { diagramPng, parseDiagram } from "./diagram";

/**
 * Builds a formal Word (.docx) report from the report Markdown, in the browser.
 * Format: Times New Roman, headings 16 pt, body 12 pt, 1 inch margins,
 * justified text and page numbers in the footer.
 */

const FONT = "Times New Roman";
const BODY_PT = 12;
const HEADING_PT = 16;
/** Page margins in twips (1440 twips = 1 inch). */
const MARGIN = 1440;

export type DocxMeta = { topic: string; date: Date; depth: string; sources: number; trust?: number | null };

export async function buildDocx(markdown: string, meta: DocxMeta): Promise<Blob> {
  // Loaded only when the user downloads, so the page stays small.
  const d = await import("docx");
  const half = (pt: number) => pt * 2; // docx sizes are in half-points

  type Run = InstanceType<typeof d.TextRun> | InstanceType<typeof d.ExternalHyperlink>;

  /** Inline Markdown (bold, italic, links, code) to Word text runs. */
  function inline(nodes: PhrasingContent[], style: { bold?: boolean; italics?: boolean } = {}): Run[] {
    const out: Run[] = [];
    for (const n of nodes) {
      switch (n.type) {
        case "text":
          out.push(new d.TextRun({ text: n.value, ...style }));
          break;
        case "strong":
          out.push(...inline(n.children, { ...style, bold: true }));
          break;
        case "emphasis":
          out.push(...inline(n.children, { ...style, italics: true }));
          break;
        case "inlineCode":
          out.push(new d.TextRun({ text: n.value, ...style }));
          break;
        case "break":
          out.push(new d.TextRun({ text: "", break: 1 }));
          break;
        case "link":
          out.push(
            new d.ExternalHyperlink({
              link: n.url,
              children: [new d.TextRun({ text: toString(n) || n.url, ...style, style: "Hyperlink" })],
            }),
          );
          break;
        default:
          if ("children" in n) out.push(...inline(n.children as PhrasingContent[], style));
          else if ("value" in n) out.push(new d.TextRun({ text: String(n.value), ...style }));
      }
    }
    return out;
  }

  // Diagrams are drawn to PNG first, because drawing is async and block() is not.
  const tree = parseMarkdown(markdown);
  const diagrams = new Map<RootContent, Awaited<ReturnType<typeof diagramPng>>>();
  for (const node of tree.children) {
    const spec = node.type === "code" && node.lang === "diagram" ? parseDiagram(node.value) : null;
    if (spec) diagrams.set(node, await diagramPng(spec));
  }

  let listCount = 0;
  const children: (InstanceType<typeof d.Paragraph> | InstanceType<typeof d.Table>)[] = [];

  function table(node: MdTable) {
    const cols = Math.max(...node.children.map((r) => r.children.length));
    const width = 12240 - 2 * MARGIN; // US Letter width minus margins
    return new d.Table({
      width: { size: width, type: d.WidthType.DXA },
      columnWidths: Array.from({ length: cols }, () => Math.floor(width / cols)),
      rows: node.children.map(
        (row, r) =>
          new d.TableRow({
            tableHeader: r === 0,
            children: Array.from({ length: cols }, (_, c) => {
              const cell = row.children[c];
              return new d.TableCell({
                shading: r === 0 ? { type: d.ShadingType.CLEAR, fill: "E7E6E6", color: "auto" } : undefined,
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                children: [
                  new d.Paragraph({
                    spacing: { after: 0 },
                    children: cell ? inline(cell.children, r === 0 ? { bold: true } : {}) : [],
                  }),
                ],
              });
            }),
          }),
      ),
    });
  }

  function block(node: RootContent) {
    switch (node.type) {
      case "heading": {
        // The report's "# Title" is already on the title block, so it is skipped.
        if (node.depth === 1) return;
        const level = node.depth === 2 ? d.HeadingLevel.HEADING_1 : d.HeadingLevel.HEADING_2;
        children.push(new d.Paragraph({ heading: level, children: inline(node.children) }));
        return;
      }
      case "paragraph":
        children.push(new d.Paragraph({ alignment: d.AlignmentType.JUSTIFIED, children: inline(node.children) }));
        return;
      case "list": {
        const instance = ++listCount;
        for (const item of node.children) {
          item.children.forEach((child, i) => {
            const runs = child.type === "paragraph" ? inline(child.children) : [new d.TextRun(toString(child))];
            children.push(
              new d.Paragraph({
                alignment: d.AlignmentType.JUSTIFIED,
                numbering: i === 0 ? { reference: node.ordered ? "ordered" : "bullets", level: 0, instance } : undefined,
                indent: i === 0 ? undefined : { left: 720 },
                children: runs,
              }),
            );
          });
        }
        return;
      }
      case "table":
        children.push(table(node));
        children.push(new d.Paragraph({ children: [] }));
        return;
      case "blockquote":
        node.children.forEach((c) => {
          if (c.type === "paragraph")
            children.push(new d.Paragraph({ indent: { left: 720 }, children: inline(c.children, { italics: true }) }));
        });
        return;
      case "thematicBreak":
        return;
      case "code": {
        const png = diagrams.get(node);
        if (png) {
          // Scale to the text width (6.5 in = 624 px at 96 dpi).
          const width = Math.min(600, png.width);
          children.push(
            new d.Paragraph({
              alignment: d.AlignmentType.CENTER,
              keepNext: true,
              children: [new d.ImageRun({ type: "png", data: png.data, transformation: { width, height: Math.round((png.height * width) / png.width) } })],
            }),
            new d.Paragraph({
              alignment: d.AlignmentType.CENTER,
              children: [new d.TextRun({ text: "Figure 1. Block diagram", italics: true, size: half(11) })],
            }),
          );
        } else if (node.lang !== "diagram" && node.value.trim()) {
          children.push(new d.Paragraph({ children: [new d.TextRun(node.value)] }));
        }
        return;
      }
      default: {
        const text = toString(node);
        if (text.trim()) children.push(new d.Paragraph({ children: [new d.TextRun(text)] }));
      }
    }
  }

  const titleNode = tree.children.find((n) => n.type === "heading" && n.depth === 1);
  const title = titleNode ? toString(titleNode) : meta.topic;

  // Title block.
  children.push(
    new d.Paragraph({ alignment: d.AlignmentType.CENTER, spacing: { after: 120 }, children: [new d.TextRun({ text: "RESEARCH REPORT", bold: true, size: half(BODY_PT), characterSpacing: 40 })] }),
    new d.Paragraph({ heading: d.HeadingLevel.TITLE, alignment: d.AlignmentType.CENTER, children: [new d.TextRun(title)] }),
    new d.Paragraph({
      alignment: d.AlignmentType.CENTER,
      spacing: { after: 60 },
      children: [new d.TextRun({ text: `Research question: ${meta.topic}`, italics: true })],
    }),
    new d.Paragraph({
      alignment: d.AlignmentType.CENTER,
      spacing: { after: 360 },
      border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: "000000", space: 8 } },
      children: [
        new d.TextRun(
          [
            meta.date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
            `${meta.sources} sources`,
            `${meta.depth} depth`,
            meta.trust != null ? `fact-check trust score ${meta.trust}%` : null,
          ]
            .filter(Boolean)
            .join("  |  "),
        ),
      ],
    }),
  );

  for (const node of tree.children) block(node);

  const headingStyle = {
    run: { font: FONT, size: half(HEADING_PT), bold: true, color: "000000" },
    paragraph: { spacing: { before: 360, after: 160 }, keepNext: true },
  };

  const doc = new d.Document({
    creator: "DIG research agent",
    title,
    description: meta.topic,
    styles: {
      default: {
        document: {
          run: { font: FONT, size: half(BODY_PT) },
          paragraph: { spacing: { after: 160, line: 276 } },
        },
        title: { run: { font: FONT, size: half(HEADING_PT), bold: true, color: "000000" }, paragraph: { spacing: { after: 120 } } },
        heading1: headingStyle,
        heading2: { ...headingStyle, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
        hyperlink: { run: { color: "1F3B99", underline: { type: d.UnderlineType.SINGLE } } },
      },
    },
    numbering: {
      config: [
        {
          reference: "ordered",
          levels: [{ level: 0, format: d.LevelFormat.DECIMAL, text: "%1.", alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }],
        },
        {
          reference: "bullets",
          levels: [{ level: 0, format: d.LevelFormat.BULLET, text: "•", alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 12240, height: 15840 },
            margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
          },
        },
        footers: {
          default: new d.Footer({
            children: [
              new d.Paragraph({
                alignment: d.AlignmentType.CENTER,
                children: [new d.TextRun({ children: ["Page ", d.PageNumber.CURRENT, " of ", d.PageNumber.TOTAL_PAGES], size: half(10) })],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return d.Packer.toBlob(doc);
}
