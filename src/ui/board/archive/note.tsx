import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

// A deliberately small Markdown subset for notes: no links, HTML, or fenced blocks.
// Globs (`src/**/*.ts`) and names such as `__init__.py` are not bold; the length cap keeps a long line of unmatched marks fast.
const marks = /(?<!`)(`+)(?!`)([^\n]*?)(?<!`)\1(?!`)|(?<!\*)\*\*(?![\s*/])(.{1,500}?)(?<![\s/])\*\*(?!\*)|(?<!\*)\*(?![\s*])([^*\n]+?)(?<!\s)\*(?!\*)|(?<![\p{L}\p{N}_])__(?![\s_])(.{1,500}?)(?<!\s)__(?!\.?[\p{L}\p{N}_])|(?<![\p{L}\p{N}_])_(?![\s_])([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu;
const heading = /^#{1,6}[ \t]+/;
const item = /^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/;

export function InlineNote({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(marks)) {
    const [whole, , code, bold, italic, underBold, underItalic] = match;
    if (match.index > end) nodes.push(text.slice(end, match.index));
    const strong = bold ?? underBold;
    nodes.push(code !== undefined ? <code key={match.index}>{code}</code>
      : strong !== undefined ? <strong key={match.index}><InlineNote text={strong} /></strong>
      : <em key={match.index}>{italic ?? underItalic}</em>);
    end = match.index + whole.length;
  }
  if (!end) return text;
  if (end < text.length) nodes.push(text.slice(end));
  return nodes;
}

export function Note({ text }: { text: string }) {
  const lines = text.trimEnd().replace(/\r\n?/g, "\n").split("\n");
  let at = 0;
  function list(start: RegExpExecArray): ReactNode {
    const listStart = at;
    const depth = indent(start[1]);
    const ordered = /^\d/.test(start[2]);
    const children: ReactNode[] = [];
    for (let match: RegExpExecArray | null = start; match && indent(match[1]) === depth && /^\d/.test(match[2]) === ordered; match = item.exec(lines[at] ?? "")) {
      const key = at++;
      const body: ReactNode[] = [<InlineNote key={key} text={match[3]} />];
      while (at < lines.length) {
        const line = lines[at];
        const nested = item.exec(line);
        if (!line.trim() || indent(line) <= depth) break;
        if (nested) body.push(list(nested));
        else { body.push(<Fragment key={at}><br /><InlineNote text={line.trim()} /></Fragment>); at++; }
      }
      children.push(<li key={key}>{body}</li>);
    }
    return ordered ? <ol key={listStart} start={Number.parseInt(start[2], 10)}>{children}</ol> : <ul key={listStart}>{children}</ul>;
  }
  const blocks: ReactNode[] = [];
  while (at < lines.length) {
    const line = lines[at].trim();
    if (!line) { at++; continue; }
    const marker = item.exec(lines[at]);
    if (marker) { blocks.push(list(marker)); continue; }
    const key = at++;
    if (heading.test(line)) {
      blocks.push(<p key={key}><strong><InlineNote text={line.replace(heading, "")} /></strong></p>);
      continue;
    }
    const paragraph: ReactNode[] = [<InlineNote key={key} text={line} />];
    while (at < lines.length && lines[at].trim() && !heading.test(lines[at].trim()) && !item.test(lines[at])) {
      paragraph.push(<Fragment key={at}><br /><InlineNote text={lines[at].trim()} /></Fragment>);
      at++;
    }
    blocks.push(<p key={key}>{paragraph}</p>);
  }
  return blocks;
}

function indent(line: string) {
  return line.match(/^[ \t]*/)?.[0].replace(/\t/g, "    ").length ?? 0;
}

export function withoutRepeatedTitle(text: string, ...titles: (string | null)[]) {
  const note = text.trimStart();
  const newline = note.indexOf("\n");
  const first = (newline === -1 ? note : note.slice(0, newline)).trim().replace(heading, "");
  return titles.some(title => title && title.trim() === first) ? (newline === -1 ? "" : note.slice(newline + 1).trimStart()) : text;
}

export function ClosingNote({ text }: { text: string }) {
  const preview = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const outer = preview.current;
    const inner = content.current;
    if (!outer || !inner || expanded) return;
    const measure = () => setOverflow(outer.scrollHeight > outer.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [expanded]);
  return <>
    <div id={id} ref={preview} className={expanded ? undefined : "ba-note-preview"}>
      <div ref={content} className="ba-note">{text.trim() ? <Note text={text} /> : <p>No closing note recorded.</p>}</div>
    </div>
    {overflow && <button type="button" className="ba-link ba-original" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show all"}</button>}
  </>;
}
