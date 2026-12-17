// Minimal Markdown parser for the minutes format (headings, paragraphs, lists, tables, **bold**).
// Shared by the on-screen preview and the Word export so both look the same.

export type Inline = { text: string; bold: boolean }[];
export type Block =
  | { type: "heading"; level: 1 | 2 | 3; content: Inline }
  | { type: "paragraph"; content: Inline }
  | { type: "list"; ordered: boolean; items: Inline[] }
  | { type: "table"; header: Inline[]; rows: Inline[][] }
  | { type: "rule" };

export function parseInline(text: string): Inline {
  const parts: Inline = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), bold: false });
    parts.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), bold: false });
  return parts.map((p) => ({ ...p, text: p.text.replace(/(^|[^*])\*([^*]+)\*/g, "$1$2") }));
}

const cells = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => parseInline(c.trim()));

export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r/g, "").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      blocks.push({ type: "heading", level: Math.min(h[1].length, 3) as 1 | 2 | 3, content: parseInline(h[2]) });
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }
    if (t.startsWith("|") && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
      const header = cells(t);
      i += 2;
      const rows: Inline[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const bullet = /^[-*+]\s+(.*)$/;
    const num = /^\d+[.)]\s+(.*)$/;
    if (bullet.test(t) || num.test(t)) {
      const ordered = num.test(t);
      const re = ordered ? num : bullet;
      const items: Inline[] = [];
      while (i < lines.length && re.test(lines[i].trim())) items.push(parseInline(re.exec(lines[i++].trim())![1]));
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#|\||[-*+]\s|\d+[.)]\s)/.test(lines[i].trim())) {
      para.push(lines[i++].trim());
    }
    if (!para.length) para.push(lines[i++].trim());
    blocks.push({ type: "paragraph", content: parseInline(para.join(" ")) });
  }
  return blocks;
}
