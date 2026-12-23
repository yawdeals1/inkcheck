// Clipboard HTML -> text + format (browser only: it needs DOMParser). Knows the habits of Google Docs (bold as a style,
// a <b> wrapper that is not bold), Word (lists as styled paragraphs) and web pages.

import { cleanFormat, looksLikeMarkdown, markdownToRich, plainToRich, safeHref, type FormatSpan, type LineFormat, type LineKind, type Rich, type SpanKind } from "./format";

const SKIP = new Set(["SCRIPT", "STYLE", "HEAD", "META", "TITLE", "LINK", "TEMPLATE", "NOSCRIPT", "BUTTON", "SVG", "IMG", "VIDEO", "AUDIO", "IFRAME", "INPUT", "SELECT", "TEXTAREA", "COL", "COLGROUP"]);
/** Blocks with space around them: a blank line in the text. */
const SPACED = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE", "PRE", "TABLE", "HR", "DL", "FIGURE", "ARTICLE", "SECTION", "HEADER", "FOOTER", "MAIN"]);
const BLOCKS = new Set([...SPACED, "DIV", "LI", "TR", "DT", "DD", "ADDRESS", "ASIDE", "NAV", "FIGCAPTION", "CAPTION", "TBODY", "THEAD", "TFOOT", "BODY"]);
const TAGS: Record<string, SpanKind> = { B: "bold", STRONG: "bold", I: "italic", EM: "italic", CITE: "italic", U: "underline", INS: "underline", S: "strike", STRIKE: "strike", DEL: "strike", CODE: "code", KBD: "code", SAMP: "code", SUB: "sub", SUP: "sup" };

interface Ctx {
  on: Partial<Record<SpanKind, string | true>>;
  pre: boolean;
  /** kind of the lines of this block */
  kind: Omit<LineFormat, "line"> | null;
  list: { tag: "ul" | "ol"; level: number; next: number } | null;
  inItem: boolean;
}

interface Line {
  text: string;
  kind: Omit<LineFormat, "line"> | null;
  spans: FormatSpan[];
}

class Builder {
  lines: Line[] = [];
  cur: Line | null = null;
  gap = false;
  /** list items that have their first line: the next lines of the item are not new items */
  private begun = new WeakSet<object>();

  add(raw: string, ctx: Ctx) {
    let t = raw.replace(/\u00a0/g, " ");
    if (!ctx.pre) {
      t = t.replace(/[ \t\r\n\f]+/g, " ");
      if (!this.cur || !this.cur.text || this.cur.text.endsWith(" ")) t = t.replace(/^ /, "");
    }
    if (!t) return;
    const parts = ctx.pre ? t.replace(/\r\n?/g, "\n").split("\n") : [t];
    parts.forEach((p, i) => {
      if (i) this.br();
      if (!p) return;
      this.cur ??= { text: "", kind: ctx.kind, spans: [] };
      const start = this.cur.text.length;
      this.cur.text += p;
      for (const [kind, v] of Object.entries(ctx.on))
        if (v) this.cur.spans.push({ start, end: this.cur.text.length, kind: kind as SpanKind, ...(kind === "link" ? { href: v as string } : {}) });
    });
  }

  private push(line: Line) {
    line.text = line.text.replace(/\s+$/, "");
    const blank = !line.text;
    const last = this.lines[this.lines.length - 1];
    if (blank && (!last || !last.text)) return; // never two blank lines, never one at the start
    if (this.gap && !blank && last && last.text) this.lines.push({ text: "", kind: null, spans: [] });
    if (!blank) this.gap = false;
    if (!blank && line.kind && (line.kind.kind === "ul" || line.kind.kind === "ol")) {
      if (this.begun.has(line.kind)) line.kind = null;
      else this.begun.add(line.kind);
    }
    this.lines.push(blank ? { text: "", kind: null, spans: [] } : line);
  }

  /** The end of a block. `space`: a blank line goes before the next line. */
  block(space: boolean) {
    if (this.cur) {
      if (this.cur.text.trim()) this.push(this.cur);
      this.cur = null;
    }
    if (space) this.gap = true;
  }

  br() {
    this.push(this.cur ?? { text: "", kind: null, spans: [] });
    this.cur = null;
  }

  rich(): Rich {
    this.block(false);
    while (this.lines.length && !this.lines[this.lines.length - 1].text) this.lines.pop();
    const text = this.lines.map((l) => l.text).join("\n");
    const lines: LineFormat[] = [];
    const spans: FormatSpan[] = [];
    let at = 0;
    this.lines.forEach((l, i) => {
      if (l.kind) lines.push({ ...l.kind, line: i });
      for (const s of l.spans) spans.push({ ...s, start: s.start + at, end: Math.min(s.end, l.text.length) + at });
      at += l.text.length + 1;
    });
    return { text, format: cleanFormat(text, { lines, spans }) };
  }
}

/** The style of the element changes what is on: `font-weight: normal` turns a <b> off (Google Docs). */
function styled(el: HTMLElement, on: Ctx["on"]): Ctx["on"] {
  const out = { ...on };
  const kind = TAGS[el.tagName];
  if (kind) out[kind] = true;
  const st = el.style;
  const w = st?.fontWeight;
  if (w) out.bold = w === "bold" || w === "bolder" || Number(w) >= 600 || undefined;
  if (st?.fontStyle) out.italic = /italic|oblique/.test(st.fontStyle) || undefined;
  const deco = st?.textDecorationLine || st?.textDecoration;
  if (deco) {
    if (/underline/.test(deco)) out.underline = true;
    if (/line-through/.test(deco)) out.strike = true;
    if (/none/.test(deco)) out.underline = out.strike = undefined;
  }
  if (st?.verticalAlign === "super") out.sup = true;
  if (st?.verticalAlign === "sub") out.sub = true;
  if (el.tagName === "A") {
    const href = safeHref(el.getAttribute("href"));
    if (href) out.link = href;
  }
  if (out.link) out.underline = undefined; // every link is underlined
  return out;
}

function walk(node: Node, ctx: Ctx, b: Builder) {
  if (node.nodeType === 3) return b.add(node.nodeValue ?? "", ctx);
  if (node.nodeType !== 1) return;
  const el = node as HTMLElement;
  const tag = el.tagName.toUpperCase();
  if (SKIP.has(tag) || el.style?.display === "none") return;
  if (tag === "BR") return b.br();
  const raw = el.getAttribute("style") ?? "";
  if (/mso-list:\s*ignore/i.test(raw)) return; // the bullet that Word draws itself
  const next: Ctx = { ...ctx, on: styled(el, ctx.on) };
  const ws = el.style?.whiteSpace;
  if (tag === "PRE" || ws?.startsWith("pre") || ws === "break-spaces") next.pre = true;
  else if (ws === "normal" || ws === "nowrap") next.pre = false;
  if (tag === "PRE") next.on = { ...next.on, code: undefined };

  const block = BLOCKS.has(tag);
  // Inside a list item, a paragraph does not open a gap: the items of a list stay together.
  const space = SPACED.has(tag) && !ctx.inItem;
  if (block) b.block(space);

  if (/^H[1-6]$/.test(tag)) {
    next.kind = { kind: `h${Math.min(3, Number(tag[1]))}` as LineKind };
    next.on = { ...next.on, bold: undefined }; // a heading is bold by itself
  } else if (tag === "BLOCKQUOTE") next.kind = { kind: "quote" };
  else if (tag === "UL" || tag === "OL") {
    const start = Number.parseInt(el.getAttribute("start") ?? "", 10);
    next.list = { tag: tag === "UL" ? "ul" : "ol", level: ctx.list ? ctx.list.level + 1 : 0, next: Number.isNaN(start) ? 1 : start };
  } else if (tag === "LI") {
    const l = ctx.list ?? { tag: "ul" as const, level: 0, next: 1 };
    const value = Number.parseInt(el.getAttribute("value") ?? "", 10);
    const num = Number.isNaN(value) ? l.next : value;
    l.next = num + 1;
    next.kind = l.tag === "ol" ? { kind: "ol", level: l.level, num } : { kind: "ul", level: l.level };
    next.inItem = true;
  } else if (/mso-list:\s*l\d+/i.test(raw)) {
    // Word: a list item is a paragraph; its number or bullet sits in a span that says "mso-list: Ignore"
    const level = Number(/level(\d+)/i.exec(raw)?.[1] ?? 1) - 1;
    const mark = [...el.querySelectorAll("[style]")].find((x) => /mso-list:\s*ignore/i.test(x.getAttribute("style") ?? ""))?.textContent?.trim() ?? "";
    const num = /^\(?(\d+|[a-z]+)[.)]/i.exec(mark);
    next.kind = num ? { kind: "ol", level, num: Number(num[1]) || num[1].toLowerCase().charCodeAt(0) - 96 } : { kind: "ul", level };
    b.gap = b.gap && !/^(ul|ol)$/.test(b.lines[b.lines.length - 1]?.kind?.kind ?? "");
  }

  if (tag === "TR") {
    [...el.children].forEach((cell, i) => {
      if (i) b.add(" | ", { ...next, pre: true, on: {} });
      const flat: Ctx = { ...next, on: styled(cell as HTMLElement, { ...next.on, ...(cell.tagName === "TH" ? { bold: true } : {}) }), pre: false };
      cellText(cell, flat, b);
    });
  } else for (const c of [...el.childNodes]) walk(c, next, b);

  if (block) b.block(space);
}

/** A table row is one line: "cell | cell". */
function cellText(cell: Node, ctx: Ctx, b: Builder) {
  for (const c of [...cell.childNodes]) {
    if (c.nodeType === 3) b.add(c.nodeValue ?? "", ctx);
    else if (c.nodeType === 1 && !SKIP.has((c as HTMLElement).tagName)) {
      const el = c as HTMLElement;
      if (el.tagName === "BR" || (BLOCKS.has(el.tagName) && b.cur && !/\s$/.test(b.cur.text))) b.add(" ", ctx);
      cellText(el, { ...ctx, on: styled(el, ctx.on) }, b);
    }
  }
}

export function htmlToRich(html: string): Rich {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const b = new Builder();
  walk(doc.body, { on: {}, pre: false, kind: null, list: null, inItem: false }, b);
  return b.rich();
}

/** What a paste (or a drop) holds. HTML wins when it has formatting or paragraphs; Markdown in plain text is read too. */
export function clipboardToRich(html: string, plain: string): Rich | null {
  if (html) {
    const r = htmlToRich(html);
    if (r.format) return r;
    if (r.text) {
      if (looksLikeMarkdown(plain)) return markdownToRich(plain.replace(/\r\n?/g, "\n"));
      return plain && !r.text.includes("\n") && plain.includes("\n") ? { text: plain.replace(/\r\n?/g, "\n") } : r;
    }
  }
  return plain ? plainToRich(plain) : null;
}

/** Put a rich text on the clipboard as HTML and as plain text. Throws when the browser blocks the clipboard. */
export async function copyRich(html: string, plain: string): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([plain], { type: "text/plain" }) })]);
  } else await navigator.clipboard.writeText(plain);
}
