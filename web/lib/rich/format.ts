// The look of a text, kept beside the plain text. Every check and rewrite reads the plain text (engine offsets index
// into it), so bold, lists and headings never change a score. Pure functions only: no DOM, no imports.

export type LineKind = "h1" | "h2" | "h3" | "ul" | "ol" | "quote";
export type SpanKind = "bold" | "italic" | "underline" | "strike" | "code" | "sub" | "sup" | "link";

/** The kind of one line of text.split("\n"). A line that is not listed is a normal paragraph line. */
export interface LineFormat {
  line: number;
  kind: LineKind;
  /** depth of a list item, 0 = top */
  level?: number;
  /** number of an "ol" item */
  num?: number;
}

/** A formatted phrase. Offsets are UTF-16 (JavaScript string) indexes; a span never crosses a line break. */
export interface FormatSpan {
  start: number;
  end: number;
  kind: SpanKind;
  href?: string;
}

export interface TextFormat {
  lines: LineFormat[];
  spans: FormatSpan[];
}

/** A text with its look. `format` is undefined when nothing is formatted. */
export interface Rich {
  text: string;
  format?: TextFormat;
}

const LINE_KINDS: LineKind[] = ["h1", "h2", "h3", "ul", "ol", "quote"];
const SPAN_KINDS: SpanKind[] = ["bold", "italic", "underline", "strike", "code", "sub", "sup", "link"];
export const MAX_LEVEL = 5;
const MAX_ITEMS = 20_000;

/** Only web and mail links: a pasted or stored format must not carry a script. */
export function safeHref(href: unknown): string | undefined {
  if (typeof href !== "string" || href.length > 2000) return undefined;
  const h = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(h) ? h : undefined;
}

/** Check a format against its text (stored or received data), split spans at line breaks and join neighbours. */
export function cleanFormat(text: string, raw: unknown): TextFormat | undefined {
  const f = raw as { lines?: unknown; spans?: unknown } | null | undefined;
  if (!f || typeof f !== "object") return undefined;
  const rows = text.split("\n");
  const lines = new Map<number, LineFormat>();
  for (const x of (Array.isArray(f.lines) ? f.lines : []).slice(0, MAX_ITEMS) as Partial<LineFormat>[]) {
    if (!x || !Number.isInteger(x.line) || !LINE_KINDS.includes(x.kind as LineKind)) continue;
    const line = x.line as number;
    if (line < 0 || line >= rows.length) continue;
    const kind = x.kind as LineKind;
    const out: LineFormat = { line, kind };
    if (kind === "ul" || kind === "ol") out.level = Math.max(0, Math.min(MAX_LEVEL, Math.trunc(Number(x.level)) || 0));
    if (kind === "ol") out.num = Number.isInteger(x.num) ? Math.max(0, Math.min(99_999, x.num as number)) : 1;
    lines.set(line, out);
  }
  const spans: FormatSpan[] = [];
  const starts: number[] = [];
  let at = 0;
  for (const r of rows) {
    starts.push(at);
    at += r.length + 1;
  }
  const lineAt = (o: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  for (const x of (Array.isArray(f.spans) ? f.spans : []).slice(0, MAX_ITEMS) as Partial<FormatSpan>[]) {
    if (!x || !Number.isInteger(x.start) || !Number.isInteger(x.end) || !SPAN_KINDS.includes(x.kind as SpanKind)) continue;
    const start = Math.max(0, x.start as number);
    const end = Math.min(text.length, x.end as number);
    const href = x.kind === "link" ? safeHref(x.href) : undefined;
    if (start >= end || (x.kind === "link" && !href)) continue;
    for (let l = lineAt(start); l < rows.length && starts[l] < end; l++) {
      const s = Math.max(start, starts[l]);
      const e = Math.min(end, starts[l] + rows[l].length);
      if (s < e) spans.push({ start: s, end: e, kind: x.kind as SpanKind, ...(href ? { href } : {}) });
    }
  }
  spans.sort((a, b) => SPAN_KINDS.indexOf(a.kind) - SPAN_KINDS.indexOf(b.kind) || a.start - b.start || a.end - b.end);
  const joined: FormatSpan[] = [];
  for (const s of spans) {
    const last = joined[joined.length - 1];
    if (last && last.kind === s.kind && last.href === s.href && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else joined.push({ ...s });
  }
  joined.sort((a, b) => a.start - b.start || b.end - a.end);
  if (!lines.size && !joined.length) return undefined;
  return { lines: [...lines.values()].sort((a, b) => a.line - b.line), spans: joined };
}

/** The part [start, end) of a rich text. A line cut at its start keeps its kind only when `whole` lines follow it. */
export function sliceRich(r: Rich, start: number, end: number): Rich {
  const text = r.text.slice(start, end);
  if (!r.format) return { text };
  const first = r.text.slice(0, start).split("\n").length - 1;
  const oneLine = !text.includes("\n");
  const count = text.split("\n").length;
  const lineStart = r.text.lastIndexOf("\n", start - 1) + 1;
  const nl = r.text.indexOf("\n", start);
  const lineEnd = nl < 0 ? r.text.length : nl;
  const partOfLine = oneLine && (start > lineStart || end < lineEnd);
  return {
    text,
    format: cleanFormat(text, {
      lines: partOfLine ? [] : r.format.lines.filter((l) => l.line >= first && l.line < first + count).map((l) => ({ ...l, line: l.line - first })),
      spans: r.format.spans.filter((s) => s.end > start && s.start < end).map((s) => ({ ...s, start: Math.max(s.start, start) - start, end: Math.min(s.end, end) - start })),
    }),
  };
}

// --------------------------------------------------------------------------------------------- output (copy, export)

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TAG: Record<Exclude<SpanKind, "link">, string> = { bold: "strong", italic: "em", underline: "u", strike: "s", code: "code", sub: "sub", sup: "sup" };

export interface Run {
  text: string;
  spans: FormatSpan[];
}

/** One line of the text, cut where a span starts or ends. */
export function lineRuns(line: string, offset: number, spans: FormatSpan[]): Run[] {
  const here = spans.filter((s) => s.end > offset && s.start < offset + line.length);
  const cuts = new Set([0, line.length]);
  for (const s of here) {
    cuts.add(Math.max(0, s.start - offset));
    cuts.add(Math.min(line.length, s.end - offset));
  }
  const at = [...cuts].sort((a, b) => a - b);
  const out: Run[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    out.push({ text: line.slice(at[i], at[i + 1]), spans: here.filter((s) => s.start <= offset + at[i] && s.end >= offset + at[i + 1]) });
  }
  return out;
}

function lineHtml(line: string, offset: number, spans: FormatSpan[]): string {
  return lineRuns(line, offset, spans)
    .map((r) => {
      let h = esc(r.text);
      for (const k of SPAN_KINDS) {
        const s = r.spans.find((x) => x.kind === k);
        if (s) h = k === "link" ? `<a href="${esc(s.href ?? "")}">${h}</a>` : `<${TAG[k as keyof typeof TAG]}>${h}</${TAG[k as keyof typeof TAG]}>`;
      }
      return h;
    })
    .join("");
}

/** Clean HTML for the clipboard: Word, Google Docs and mail apps paste it with its look. */
export function toHtml(r: Rich): string {
  const rows = r.text.split("\n");
  const kinds = new Map((r.format?.lines ?? []).map((l) => [l.line, l]));
  const spans = r.format?.spans ?? [];
  if (rows.length === 1 && !kinds.size) return lineHtml(rows[0], 0, spans);
  const out: string[] = [];
  const open: { tag: string; level: number }[] = []; // lists that are open; each one but the last has an open <li>
  let para: { tag: string; lines: string[] } | null = null;
  const flush = () => {
    if (para) out.push(para.tag === "quote" ? `<blockquote><p>${para.lines.join("<br>")}</p></blockquote>` : `<p>${para.lines.join("<br>")}</p>`);
    para = null;
  };
  const close = (to: number) => {
    while (open.length > to) out.push(`</li></${open.pop()!.tag}>`);
  };
  let offset = 0;
  rows.forEach((row, i) => {
    const l = kinds.get(i);
    const html = lineHtml(row, offset, spans);
    offset += row.length + 1;
    if (!row.trim()) {
      flush();
      // a blank line between two items of one list does not end the list
      const next = kinds.get(i + 1);
      if (!open.length || !next || (next.kind !== "ul" && next.kind !== "ol")) close(0);
      return;
    }
    if (l && (l.kind === "ul" || l.kind === "ol")) {
      flush();
      const level = l.level ?? 0;
      while (open.length && open[open.length - 1].level > level) close(open.length - 1);
      const top = open[open.length - 1];
      if (top && top.level === level && top.tag !== l.kind) close(open.length - 1);
      const same = open[open.length - 1];
      if (same && same.level === level) out.push("</li>");
      else {
        out.push(l.kind === "ol" && (l.num ?? 1) !== 1 ? `<ol start="${l.num}">` : `<${l.kind}>`);
        open.push({ tag: l.kind, level });
      }
      out.push(`<li>${html}`);
      return;
    }
    close(0);
    if (l && l.kind !== "quote") {
      flush();
      out.push(`<${l.kind}>${html}</${l.kind}>`);
      return;
    }
    const tag = l ? "quote" : "p";
    if (para && para.tag !== tag) flush();
    para ??= { tag, lines: [] };
    para.lines.push(html);
  });
  flush();
  close(0);
  return out.join("");
}

/** Plain text with visible list marks, for apps that take no formatting. */
export function toPlain(r: Rich): string {
  if (!r.format?.lines.length) return r.text;
  const kinds = new Map(r.format.lines.map((l) => [l.line, l]));
  return r.text
    .split("\n")
    .map((row, i) => {
      const l = kinds.get(i);
      if (!l || (l.kind !== "ul" && l.kind !== "ol")) return row;
      return "   ".repeat(l.level ?? 0) + (l.kind === "ul" ? "- " : `${l.num ?? 1}. `) + row;
    })
    .join("\n");
}

// --------------------------------------------------------------------------------------------- Markdown -> rich

const MD_BULLET = /^(\s*)[-*+•‣▪]\s+(?=\S)/;
const MD_NUMBER = /^(\s*)(\d{1,3})[.)]\s+(?=\S)/;
const MD_HEADING = /^(#{1,6})\s+(?=\S)/;
const MD_INLINE: { re: RegExp; kinds: SpanKind[] }[] = [
  { re: /`([^`\n]+)`/, kinds: ["code"] },
  { re: /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/i, kinds: ["link"] },
  { re: /\*\*\*(?=\S)([^\n]*?\S)\*\*\*/, kinds: ["bold", "italic"] },
  { re: /\*\*(?=\S)([^\n]*?\S)\*\*/, kinds: ["bold"] },
  { re: /(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/u, kinds: ["bold"] },
  { re: /~~(?=\S)([^\n]*?\S)~~/, kinds: ["strike"] },
  { re: /(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}*])/u, kinds: ["italic"] },
  { re: /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/u, kinds: ["italic"] },
];

/** The text has marks that only Markdown uses (a heading, **bold**, a link), or a list of two or more items. */
export function looksLikeMarkdown(text: string): boolean {
  if (/^#{1,6}\s+\S/m.test(text) || /\*\*\S(?:[^\n]*?\S)?\*\*/.test(text) || /\]\((?:https?:\/\/|mailto:)[^\s)]+\)/i.test(text)) return true;
  const rows = text.split("\n").filter((x) => x.trim());
  return rows.some((x, i) => i > 0 && ((MD_BULLET.test(x) && MD_BULLET.test(rows[i - 1])) || (MD_NUMBER.test(x) && MD_NUMBER.test(rows[i - 1]))));
}

function inline(src: string): { text: string; spans: FormatSpan[] } {
  let first: { m: RegExpExecArray; kinds: SpanKind[] } | null = null;
  for (const { re, kinds } of MD_INLINE) {
    const m = re.exec(src);
    if (m && (!first || m.index < first.m.index)) first = { m, kinds };
  }
  if (!first) return { text: src, spans: [] };
  const { m, kinds } = first;
  const before = src.slice(0, m.index);
  const inner = kinds[0] === "code" ? { text: m[1], spans: [] } : inline(m[1]);
  const after = inline(src.slice(m.index + m[0].length));
  const a = before.length;
  const b = a + inner.text.length;
  return {
    text: before + inner.text + after.text,
    spans: [
      ...kinds.map((kind) => ({ start: a, end: b, kind, ...(kind === "link" ? { href: m[2] } : {}) })),
      ...inner.spans.map((s) => ({ ...s, start: s.start + a, end: s.end + a })),
      ...after.spans.map((s) => ({ ...s, start: s.start + b, end: s.end + b })),
    ],
  };
}

export function markdownToRich(src: string): Rich {
  const lines: LineFormat[] = [];
  const spans: FormatSpan[] = [];
  const out: string[] = [];
  let offset = 0;
  const indents: number[] = [];
  src.split("\n").forEach((row, i) => {
    let kind: LineFormat | null = null;
    let m: RegExpExecArray | null;
    if ((m = MD_HEADING.exec(row))) kind = { line: i, kind: `h${Math.min(3, m[1].length)}` as LineKind };
    else if ((m = MD_BULLET.exec(row)) || (m = MD_NUMBER.exec(row))) {
      const indent = m[1].replace(/\t/g, "    ").length;
      while (indents.length && indents[indents.length - 1] > indent) indents.pop();
      if (!indents.length || indents[indents.length - 1] < indent) indents.push(indent);
      const level = Math.min(MAX_LEVEL, indents.length - 1);
      kind = m[2] === undefined ? { line: i, kind: "ul", level } : { line: i, kind: "ol", level, num: Number(m[2]) };
    } else if ((m = /^>\s?/.exec(row))) kind = { line: i, kind: "quote" };
    else if (row.trim()) indents.length = 0;
    if (kind) lines.push(kind);
    const r = inline(m ? row.slice(m[0].length) : row);
    for (const s of r.spans) spans.push({ ...s, start: s.start + offset, end: s.end + offset });
    out.push(r.text);
    offset += r.text.length + 1;
  });
  const text = out.join("\n");
  return { text, format: cleanFormat(text, { lines, spans }) };
}

/** Plain text from the clipboard or a file: Markdown marks become formatting, other text stays as it is. */
export function plainToRich(text: string): Rich {
  const t = text.replace(/\r\n?/g, "\n");
  return looksLikeMarkdown(t) ? markdownToRich(t) : { text: t };
}
