import { Fragment, useMemo, type ReactNode } from "react";
import type { JSONContent } from "@tiptap/core";
import { citationPattern, parseAiMarkdown } from "../lib/organize";
import { isCitationText } from "../lib/ask";
import type { AskSource } from "../lib/types";

export type OpenSource = (source: AskSource, trigger: HTMLButtonElement, paragraph?: number) => void;

function withCitations(text: string, sources: AskSource[], open: OpenSource): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(citationPattern)) {
    const source = sources.find((item) => item.index === Number(match[1]));
    if (!source) continue;
    const paragraph = match[2] ? Number(match[2]) : undefined;
    const name = source.path || source.title || source.text.slice(0, 90);
    const label = paragraph ? name + " · 核对引用段落" : name;
    parts.push(text.slice(cursor, match.index), (
      <button type="button" className="ai-cite" key={match.index}
        aria-label={"核对来源 " + source.index + " · " + label}
        title={label} data-paragraph={paragraph}
        onClick={(event) => open(source, event.currentTarget, paragraph)}>
        [{source.index}]
      </button>
    ));
    cursor = match.index + match[0].length;
  }
  return cursor ? [...parts, text.slice(cursor)] : text;
}

// Render an explicit subset as React nodes. Never execute HTML, navigate to
// model-generated links or fetch remote images while displaying a response.
export function AskAnswer({ text, sources, onCite }: {
  text: string; sources: AskSource[]; onCite: OpenSource;
}) {
  const doc = useMemo(() => {
    try { return parseAiMarkdown(text); } catch { return null; }
  }, [text]);
  if (!doc?.content?.length) return <>{text}</>;
  const render = (node: JSONContent, index: number): ReactNode => {
    if (node.type === "text") {
      let inline: ReactNode = isCitationText(node) ? withCitations(node.text ?? "", sources, onCite) : node.text;
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") inline = <strong>{inline}</strong>;
        if (mark.type === "italic") inline = <em>{inline}</em>;
        if (mark.type === "strike") inline = <s>{inline}</s>;
        if (mark.type === "code") inline = <code>{inline}</code>;
      }
      return <Fragment key={index}>{inline}</Fragment>;
    }
    if (node.type === "codeBlock") {
      return <pre key={index}><code>{node.content?.map((line) => line.text).join("")}</code></pre>;
    }
    const children = node.content?.map(render);
    switch (node.type) {
      case "paragraph": return <p key={index}>{children}</p>;
      case "heading": return <h4 key={index}>{children}</h4>;
      case "hardBreak": return <br key={index} />;
      case "horizontalRule": return <hr key={index} />;
      case "bulletList": return <ul key={index}>{children}</ul>;
      case "orderedList": return <ol key={index}>{children}</ol>;
      case "listItem": return <li key={index}>{children}</li>;
      case "blockquote": return <blockquote key={index}>{children}</blockquote>;
      case "table": return <div className="ai-table-scroll" key={index} tabIndex={0}>
        <table><tbody>{children}</tbody></table>
      </div>;
      case "tableRow": return <tr key={index}>{children}</tr>;
      case "tableHeader": return <th key={index}>{children}</th>;
      case "tableCell": return <td key={index}>{children}</td>;
      default: return <Fragment key={index}>{children}</Fragment>;
    }
  };
  return <div className="ai-markdown">{doc.content.map(render)}</div>;
}
