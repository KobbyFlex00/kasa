import {
  AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType,
} from "docx";
import { parseMarkdown, type Inline } from "./markdown";

const runs = (inline: Inline, bold = false) =>
  inline.map((p) => new TextRun({ text: p.text, bold: bold || p.bold }));

const border = { style: BorderStyle.SINGLE, size: 4, color: "999999" };

export async function minutesToDocx(markdown: string): Promise<Blob> {
  const children: (Paragraph | Table)[] = [];
  for (const b of parseMarkdown(markdown)) {
    if (b.type === "heading") {
      const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][b.level - 1];
      children.push(new Paragraph({ heading: level, children: runs(b.content),
        alignment: b.level === 1 ? AlignmentType.CENTER : undefined, spacing: { before: 240, after: 120 } }));
    } else if (b.type === "paragraph") {
      children.push(new Paragraph({ children: runs(b.content), spacing: { after: 120 } }));
    } else if (b.type === "list") {
      b.items.forEach((item, n) =>
        children.push(b.ordered
          ? new Paragraph({ children: [new TextRun(`${n + 1}. `), ...runs(item)], indent: { left: 360 } })
          : new Paragraph({ children: runs(item), bullet: { level: 0 } })));
    } else if (b.type === "table") {
      const row = (cells: Inline[], header: boolean) =>
        new TableRow({ tableHeader: header, children: cells.map((c) => new TableCell({
          children: [new Paragraph({ children: runs(c, header) })],
          borders: { top: border, bottom: border, left: border, right: border },
          shading: header ? { fill: "EEEEEE" } : undefined,
        })) });
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [row(b.header, true), ...b.rows.map((r) => row(r, false))] }));
      children.push(new Paragraph({ text: "" }));
    } else {
      children.push(new Paragraph({ border: { bottom: border }, text: "" }));
    }
  }
  const doc = new Document({
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [{ children }],
  });
  return Packer.toBlob(doc);
}
