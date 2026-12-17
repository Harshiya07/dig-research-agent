"use client";

import { memo, useMemo } from "react";
import Markdown from "@/components/Markdown";
import { splitBlocks } from "@/lib/client/blocks";
import { diagramSvg, parseDiagram } from "@/lib/client/diagram";

type Props = {
  markdown: string;
  topic: string;
  meta: string;
  /** Block ids to highlight as the answer to a question. */
  highlight: string[];
  /** Block ids to mark as newly added to the report. */
  added: string[];
  writing: boolean;
};

/**
 * Shows the report as a document page that matches the Word export
 * (Times New Roman, 16 pt headings, 12 pt text). Each block is rendered on its
 * own with a `data-block` id, so answers can be highlighted in place.
 */
function ReportPreview({ markdown, topic, meta, highlight, added, writing }: Props) {
  const blocks = useMemo(() => splitBlocks(markdown), [markdown]);
  const titleBlock = blocks.find((b) => b.kind === "heading" && b.md.startsWith("# "));
  const hl = new Set(highlight);
  const add = new Set(added);

  return (
    <div className="doc-page">
      <div className="doc-kicker">RESEARCH REPORT</div>
      <div className="doc-title">{titleBlock ? titleBlock.text : topic}</div>
      <div className="doc-meta">
        <div>
          <i>Research question: {topic}</i>
        </div>
        <div>{meta}</div>
      </div>
      {blocks
        .filter((b) => b !== titleBlock)
        .map((b) => (
          <div
            key={b.id}
            id={`block-${b.id}`}
            data-block={b.id}
            className={`doc-block ${hl.has(b.id) ? "hl" : ""} ${add.has(b.id) ? "added" : ""}`}
          >
            {b.kind === "diagram" ? <Diagram code={b.code ?? ""} /> : <Markdown>{b.md}</Markdown>}
          </div>
        ))}
      {writing && <span className="blink font-mono">▍</span>}
    </div>
  );
}

function Diagram({ code }: { code: string }) {
  const spec = parseDiagram(code);
  if (!spec) return <p className="doc-diagram-wait">[Drawing the block diagram…]</p>;
  // The SVG is built by our own code with every label escaped.
  return <div className="doc-diagram" dangerouslySetInnerHTML={{ __html: diagramSvg(spec).svg }} />;
}

export default memo(ReportPreview);
