/**
 * Block diagrams. The writer agent puts a small JSON spec in a ```diagram code
 * block: a title and layers of boxes that flow from top to bottom. This file
 * checks the spec and draws it as an SVG (for the preview) or a PNG (for Word).
 */

export type DiagramSpec = { title: string; layers: string[][] };

export function parseDiagram(json: string): DiagramSpec | null {
  try {
    const d = JSON.parse(json);
    if (!Array.isArray(d?.layers)) return null;
    const layers = (d.layers as unknown[])
      .filter(Array.isArray)
      .map((l) => (l as unknown[]).filter((b) => typeof b === "string" && b.trim()).map((b) => (b as string).trim().slice(0, 80)).slice(0, 4))
      .filter((l) => l.length)
      .slice(0, 6);
    if (layers.length < 2) return null;
    return { title: typeof d.title === "string" ? d.title.slice(0, 100) : "", layers };
  } catch {
    return null; // still streaming, or not valid JSON
  }
}

const WIDTH = 680;
const PAD = 20;
const GAP_X = 16;
const GAP_Y = 46;
const LINE = 17;
const FONT = "'Times New Roman', Times, serif";

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Greedy word wrap by an estimated character width. */
function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && (line + " " + word).length > maxChars) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

export function diagramSvg(spec: DiagramSpec): { svg: string; width: number; height: number } {
  const parts: string[] = [];
  const titleH = spec.title ? 34 : 8;
  let y = titleH;
  const rows = spec.layers.map((layer) => {
    const n = layer.length;
    const boxW = (WIDTH - 2 * PAD - GAP_X * (n - 1)) / n;
    const wrapped = layer.map((label) => wrap(label, Math.max(8, Math.floor(boxW / 7.4))));
    const boxH = Math.max(46, Math.max(...wrapped.map((l) => l.length)) * LINE + 22);
    const boxes = wrapped.map((lines, i) => ({ x: PAD + i * (boxW + GAP_X), y, w: boxW, h: boxH, lines }));
    y += boxH + GAP_Y;
    return boxes;
  });
  const height = y - GAP_Y + PAD;

  parts.push(`<rect width="${WIDTH}" height="${height}" fill="#ffffff"/>`);
  if (spec.title)
    parts.push(`<text x="${WIDTH / 2}" y="22" text-anchor="middle" font-family="${FONT}" font-size="16" font-weight="bold" fill="#000">${esc(spec.title)}</text>`);

  // Arrows between layers: stubs down to a shared bus line, then arrows into each box below.
  rows.slice(0, -1).forEach((row, r) => {
    const next = rows[r + 1];
    const top = row[0].y + row[0].h;
    const bottom = next[0].y;
    const busY = top + (bottom - top) / 2;
    const xs = [...row, ...next].map((b) => b.x + b.w / 2);
    const line = (x1: number, y1: number, x2: number, y2: number, arrow = false) =>
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000" stroke-width="1.5"${arrow ? ' marker-end="url(#arrow)"' : ""}/>`);
    row.forEach((b) => line(b.x + b.w / 2, top, b.x + b.w / 2, busY));
    if (Math.min(...xs) !== Math.max(...xs)) line(Math.min(...xs), busY, Math.max(...xs), busY);
    next.forEach((b) => line(b.x + b.w / 2, busY, b.x + b.w / 2, bottom - 2, true));
  });

  rows.forEach((row, r) =>
    row.forEach((b) => {
      const fill = r === 0 ? "#e7e6e6" : r === rows.length - 1 ? "#f3f3f3" : "#ffffff";
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${fill}" stroke="#000" stroke-width="1.5"/>`);
      const startY = b.y + b.h / 2 - ((b.lines.length - 1) * LINE) / 2 + 5;
      b.lines.forEach((l, i) =>
        parts.push(`<text x="${b.x + b.w / 2}" y="${startY + i * LINE}" text-anchor="middle" font-family="${FONT}" font-size="14" fill="#000">${esc(l)}</text>`),
      );
    }),
  );

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#000"/></marker></defs>${parts.join("")}</svg>`;
  return { svg, width: WIDTH, height };
}

/** Draws the diagram to a PNG (2x resolution) for the Word file. Browser only. */
export async function diagramPng(spec: DiagramSpec): Promise<{ data: ArrayBuffer; width: number; height: number }> {
  const { svg, width, height } = diagramSvg(spec);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("PNG failed"))), "image/png"));
  return { data: await blob.arrayBuffer(), width, height };
}
