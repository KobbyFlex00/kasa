import { Fragment } from "react";
import { parseMarkdown, type Inline } from "@/lib/markdown";

const Text = ({ inline }: { inline: Inline }) => (
  <>{inline.map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : <Fragment key={i}>{p.text}</Fragment>))}</>
);

export function MinutesPreview({ markdown }: { markdown: string }) {
  return (
    <article className="minutes">
      {parseMarkdown(markdown).map((b, i) => {
        switch (b.type) {
          case "heading": {
            const H = (`h${b.level}`) as "h1" | "h2" | "h3";
            return <H key={i}><Text inline={b.content} /></H>;
          }
          case "paragraph":
            return <p key={i}><Text inline={b.content} /></p>;
          case "list": {
            const L = b.ordered ? "ol" : "ul";
            return <L key={i}>{b.items.map((it, j) => <li key={j}><Text inline={it} /></li>)}</L>;
          }
          case "table":
            return (
              <table key={i}>
                <thead><tr>{b.header.map((c, j) => <th key={j}><Text inline={c} /></th>)}</tr></thead>
                <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}><Text inline={c} /></td>)}</tr>)}</tbody>
              </table>
            );
          default:
            return <hr key={i} className="my-4" />;
        }
      })}
    </article>
  );
}
