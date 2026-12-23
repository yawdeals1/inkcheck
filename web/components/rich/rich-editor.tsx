"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Extension, Mark as TiptapMark, Node } from "@tiptap/core";
import { redo, redoDepth, undo, undoDepth } from "@tiptap/pm/history";
import { Fragment, Slice, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { cn } from "@/lib/cn";
import { MAX_LEVEL, cleanFormat, lineRuns, sliceRich, toHtml, toPlain, type FormatSpan, type LineFormat, type Rich, type TextFormat } from "@/lib/rich/format";
import { clipboardToRich } from "@/lib/rich/html";
import { pieces } from "@/components/scan/highlighted-text";
import type { Mark } from "@/components/scan/types";

// The document is a flat list of lines: line n of the document is line n of text.split("\n"), empty lines included.
// So the plain text of the editor is exact, and a text offset is a document position plus the number of its line.

const Doc = Node.create({ name: "doc", topNode: true, content: "line+" });

const Line = Node.create({
  name: "line",
  group: "block",
  content: "text*",
  addAttributes: () => ({ kind: { default: null }, level: { default: 0 }, num: { default: 1 } }),
  parseHTML: () => [{ tag: "p" }, { tag: "div" }],
  renderHTML({ node }) {
    const { kind, level, num } = node.attrs as LineAttrs;
    const heading = kind && /^h[1-3]$/.test(kind);
    return [
      "div",
      {
        class: "rt-line",
        ...(kind ? { "data-kind": kind } : {}),
        ...(heading ? { role: "heading", "aria-level": kind[1] } : {}),
        ...(kind === "ul" || kind === "ol" ? { style: `--rt-level:${level}`, "data-marker": kind === "ol" ? `${num}.` : level % 2 ? "◦" : "•" } : {}),
      },
      0,
    ];
  },
});

const script = (name: "sub" | "sup") => TiptapMark.create({ name, parseHTML: () => [{ tag: name }], renderHTML: () => [name, 0] });

interface LineAttrs {
  kind: LineFormat["kind"] | null;
  level: number;
  num: number;
}

const isItem = (n: PMNode | null | undefined) => n?.attrs.kind === "ul" || n?.attrs.kind === "ol";

function lineNodes(schema: Schema, r: Rich): PMNode[] {
  const kinds = new Map((r.format?.lines ?? []).map((l) => [l.line, l]));
  const spans = r.format?.spans ?? [];
  let offset = 0;
  let from = 0; // spans are sorted by start and never cross a line
  return r.text.split("\n").map((row, i) => {
    const here: FormatSpan[] = [];
    while (from < spans.length && spans[from].start < offset + row.length) here.push(spans[from++]);
    const content = lineRuns(row, offset, here)
      .filter((x) => x.text)
      .map((x) => schema.text(x.text, x.spans.map((s) => schema.marks[s.kind].create(s.kind === "link" ? { href: s.href } : null))));
    offset += row.length + 1;
    const k = kinds.get(i);
    return schema.nodes.line.create(k ? { kind: k.kind, level: k.level ?? 0, num: k.num ?? 1 } : null, content);
  });
}

function docToRich(doc: PMNode): Rich {
  const rows: string[] = [];
  const lines: LineFormat[] = [];
  const spans: FormatSpan[] = [];
  let offset = 0;
  doc.forEach((line, _pos, i) => {
    const a = line.attrs as LineAttrs;
    if (a.kind) lines.push({ line: i, kind: a.kind, level: a.level, num: a.num });
    let at = offset;
    line.forEach((t) => {
      const len = t.text?.length ?? 0;
      for (const m of t.marks) spans.push({ start: at, end: at + len, kind: m.type.name as FormatSpan["kind"], ...(m.type.name === "link" ? { href: m.attrs.href as string } : {}) });
      at += len;
    });
    rows.push(line.textContent);
    offset += line.textContent.length + 1;
  });
  const text = rows.join("\n");
  return { text, format: lines.length || spans.length ? cleanFormat(text, { lines, spans }) : undefined };
}

/** Document position -> text offset. */
function posToOffset(doc: PMNode, pos: number): number {
  const $p = doc.resolve(pos);
  return $p.depth ? $p.pos - 1 - $p.index(0) : Math.max(0, pos - $p.index(0) - (pos >= doc.content.size ? 1 : 0));
}

// ------------------------------------------------------------------------------------------------ highlights

const marksKey = new PluginKey<DecorationSet>("richMarks");

function highlightPlugin(placeholder: string) {
  return new Plugin<DecorationSet>({
    key: marksKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, old) => (tr.getMeta(marksKey) as DecorationSet | undefined) ?? (tr.docChanged ? old.map(tr.mapping, tr.doc) : old),
    },
    props: {
      decorations(state) {
        const set = marksKey.getState(state) ?? DecorationSet.empty;
        const only = state.doc.childCount === 1 ? state.doc.firstChild : null;
        if (!placeholder || !only || only.content.size || only.attrs.kind) return set;
        return set.add(state.doc, [Decoration.node(0, only.nodeSize, { "data-placeholder": placeholder })]);
      },
    },
  });
}

function buildMarks(doc: PMNode, text: string, marks: Mark[], activeId?: string | null, flashId?: string | null): DecorationSet {
  const out: Decoration[] = [];
  let at = 0;
  let line = 0;
  for (const p of pieces(text, marks)) {
    const start = at + line + 1;
    at += p.text.length;
    line += p.text.split("\n").length - 1;
    const m = p.mark;
    if (!m) continue;
    const id = m.id ?? `m${p.idx}`;
    const style = [
      m.color ? `background-color:${m.color}` : "",
      m.underline ? `text-decoration:underline 2px ${m.underline};text-underline-offset:3px` : "",
    ].filter(Boolean);
    out.push(
      Decoration.inline(start, Math.min(at + line + 1, doc.content.size), {
        "data-mark-id": id,
        class: cn("rt-mark", activeId === id && "ring-2 ring-ink/70", flashId === id && "animate-pulse-soft", m.className),
        style: style.join(";"),
      }),
    );
  }
  return DecorationSet.create(doc, out);
}

// ------------------------------------------------------------------------------------------------ editing

/** Numbered items that follow each other count up, whatever was typed, split or removed. */
function renumber(state: EditorState): Transaction | null {
  const tr = state.tr;
  const last: (number | null)[] = []; // per level: number of the item above
  state.doc.forEach((n, pos) => {
    const a = n.attrs as LineAttrs;
    if (!isItem(n)) {
      last.length = 0;
      return;
    }
    last.length = Math.min(last.length, a.level + 1);
    const prev = last[a.level];
    if (a.kind !== "ol") {
      last[a.level] = null;
      return;
    }
    const num = typeof prev === "number" ? prev + 1 : a.num;
    if (num !== a.num) tr.setNodeMarkup(pos, undefined, { ...a, num });
    last[a.level] = num;
  });
  return tr.docChanged ? tr : null;
}

function insertRich(view: EditorView, r: Rich, at?: number) {
  const { state } = view;
  const tr = state.tr;
  if (at !== undefined) tr.setSelection(TextSelection.near(tr.doc.resolve(at)));
  const nodes = lineNodes(state.schema, r);
  const $from = tr.selection.$from;
  // On an empty line (or over whole lines) the first pasted line brings its own kind.
  const own = $from.depth > 0 && $from.parentOffset === 0 && (!tr.selection.empty || !$from.parent.content.size);
  const linePos = $from.depth > 0 ? $from.before(1) : 0;
  tr.replaceSelection(new Slice(Fragment.from(nodes), 1, 1));
  const first = tr.doc.nodeAt(linePos);
  if (own && first && nodes[0].attrs.kind) tr.setNodeMarkup(linePos, undefined, nodes[0].attrs);
  view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
}

function breakLine(view: EditorView, plain: boolean): boolean {
  const { state } = view;
  const tr = state.tr.deleteSelection();
  const $p = tr.selection.$from;
  if (!$p.depth) return false;
  const a = $p.parent.attrs as LineAttrs;
  if (isItem($p.parent) && !$p.parent.content.size) {
    // Enter on an empty item ends the list
    tr.setNodeMarkup($p.before(1), undefined, a.level ? { ...a, level: a.level - 1 } : null);
  } else {
    const keep = !plain && (isItem($p.parent) || a.kind === "quote");
    const heading = a.kind?.startsWith("h") && $p.parentOffset < $p.parent.content.size;
    tr.split($p.pos, 1, [{ type: state.schema.nodes.line, attrs: keep || heading ? a : null }]);
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

function changeLevel(view: EditorView, by: 1 | -1): boolean {
  const { state } = view;
  const { from, to } = state.selection;
  const tr = state.tr;
  let items = 0;
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (!isItem(n)) return false;
    items++;
    const level = Math.max(0, Math.min(MAX_LEVEL, n.attrs.level + by));
    if (level !== n.attrs.level) tr.setNodeMarkup(pos, undefined, { ...n.attrs, level, num: 1 });
    return false;
  });
  if (tr.docChanged) view.dispatch(tr);
  return items > 0; // outside a list, Tab moves the focus as usual
}

const Editing = Extension.create<{ placeholder: string }>({
  name: "richEditing",
  priority: 1000,
  addOptions: () => ({ placeholder: "" }),
  addKeyboardShortcuts() {
    const view = () => this.editor.view;
    return {
      Enter: () => breakLine(view(), false),
      "Shift-Enter": () => breakLine(view(), true),
      Tab: () => changeLevel(view(), 1),
      "Shift-Tab": () => changeLevel(view(), -1),
      Backspace: () => {
        const { selection, tr } = view().state;
        const { $from, empty } = selection;
        if (!empty || !$from.depth || $from.parentOffset || !$from.parent.attrs.kind) return false;
        view().dispatch(tr.setNodeMarkup($from.before(1), undefined, null));
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    return [
      highlightPlugin(this.options.placeholder),
      new Plugin({ key: new PluginKey("richNumbers"), appendTransaction: (trs, _old, state) => (trs.some((t) => t.docChanged && !t.getMeta("rich:load")) ? renumber(state) : null) }),
    ];
  },
});

function copySelection(view: EditorView, e: ClipboardEvent, cut: boolean): boolean {
  const { from, to, empty } = view.state.selection;
  if (empty || !e.clipboardData) return false;
  const { doc } = view.state;
  const part = sliceRich(docToRich(doc), posToOffset(doc, from), posToOffset(doc, to));
  e.preventDefault();
  e.clipboardData.setData("text/html", toHtml(part));
  e.clipboardData.setData("text/plain", toPlain(part));
  if (cut && view.editable) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
  return true;
}

// ------------------------------------------------------------------------------------------------ component

export interface RichEditorHandle {
  focus: () => void;
  undo: () => void;
  redo: () => void;
}

export interface RichEditorProps {
  text: string;
  format?: TextFormat;
  onChange?: (value: Rich, history: { canUndo: boolean; canRedo: boolean }) => void;
  /** Called on each paste, before the text changes. `all`: the paste replaces the whole text. */
  onPaste?: (all: boolean) => void;
  /** Highlights, with engine offsets into `text`. */
  marks?: Mark[];
  activeId?: string | null;
  flashId?: string | null;
  onMarkClick?: (m: Mark) => void;
  readOnly?: boolean;
  dimmed?: boolean;
  /** Cmd/Ctrl + Enter. */
  onSubmit?: () => void;
  placeholder?: string;
  ariaLabel?: string;
  spellCheck?: boolean;
  id?: string;
  testId?: string;
  className?: string;
}

const NO_MARKS: Mark[] = [];

/**
 * The text box of the app: it keeps the paragraphs, headings, lists, bold, italics and links of a paste, and shows
 * the highlights over them. The parent holds `text` and `format` (lib/rich/format.ts).
 */
export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(props, ref) {
  const { text, format, marks = NO_MARKS, activeId, flashId, onMarkClick, readOnly = false, dimmed, className, placeholder = "", ariaLabel = "Document text", spellCheck = false, id, testId } = props;
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  /** What the editor holds now, as the parent knows it. */
  const held = useRef<Rich>({ text, format });
  const rootRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ id: string; label: string; x: number; y: number } | null>(null);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        document: false,
        paragraph: false,
        heading: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        listKeymap: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        hardBreak: false,
        gapcursor: false,
        trailingNode: false,
        link: { openOnClick: false, autolink: false, linkOnPaste: false },
      }),
      Doc,
      Line,
      script("sub"),
      script("sup"),
      Editing.configure({ placeholder }),
    ],
    [placeholder],
  );

  const editor = useEditor({
    extensions,
    editable: !readOnly,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    enableInputRules: false,
    enablePasteRules: false,
    onBeforeCreate: ({ editor: ed }) => {
      // Built from nodes, not from HTML: spaces and empty lines stay exactly as they are.
      ed.options.content = ed.schema.nodes.doc.create(null, lineNodes(ed.schema, held.current)).toJSON();
    },
    editorProps: {
      attributes: { class: "rt-doc", role: "textbox", "aria-multiline": "true" },
      handleKeyDown: (_view, e) => {
        const submit = latest.current.onSubmit;
        if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !submit) return false;
        submit();
        return true;
      },
      handlePaste: (view, e) => {
        const r = clipboardToRich(e.clipboardData?.getData("text/html") ?? "", e.clipboardData?.getData("text/plain") ?? "");
        if (!r?.text) return false;
        const { from, to } = view.state.selection;
        latest.current.onPaste?.(from <= 1 && to >= view.state.doc.content.size - 1);
        insertRich(view, r);
        return true;
      },
      handleDrop: (view, e, _slice, moved) => {
        const data = (e as DragEvent).dataTransfer;
        if (moved || !data || data.files.length) return false;
        const r = clipboardToRich(data.getData("text/html"), data.getData("text/plain"));
        const at = view.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY });
        if (!r?.text || !at) return false;
        e.preventDefault();
        insertRich(view, r, at.pos);
        return true;
      },
      handleDOMEvents: {
        copy: (view, e) => copySelection(view, e as ClipboardEvent, false),
        cut: (view, e) => copySelection(view, e as ClipboardEvent, true),
      },
    },
    onTransaction: ({ editor: ed, transaction: tr }) => {
      if (!tr.docChanged || tr.getMeta("rich:load")) return;
      held.current = docToRich(ed.state.doc);
      latest.current.onChange?.(held.current, { canUndo: undoDepth(ed.state) > 0, canRedo: redoDepth(ed.state) > 0 });
    },
  });

  // The parent changed the text itself (an example, a file, a new scan, "Undo all edits").
  useEffect(() => {
    if (!editor || (held.current.text === text && held.current.format === format)) return;
    held.current = { text, format };
    const { state } = editor;
    const fresh = state.doc.childCount === 1 && !state.doc.firstChild?.content.size;
    const tr = state.tr.replaceWith(0, state.doc.content.size, lineNodes(state.schema, held.current)).setMeta("rich:load", true);
    if (fresh) tr.setMeta("addToHistory", false);
    editor.view.dispatch(tr.setSelection(TextSelection.atStart(tr.doc)));
  }, [editor, text, format]);

  useEffect(() => {
    if (!editor || editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n").length !== text.length) return;
    editor.view.dispatch(editor.state.tr.setMeta(marksKey, buildMarks(editor.state.doc, text, marks, activeId, flashId)).setMeta("addToHistory", false));
  }, [editor, text, format, marks, activeId, flashId]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly, false);
    const el = editor.view.dom;
    el.setAttribute("aria-label", ariaLabel);
    el.setAttribute("spellcheck", String(spellCheck));
    el.setAttribute("aria-readonly", String(readOnly));
    if (id) el.id = id;
    if (testId) el.dataset.testid = testId;
  }, [editor, readOnly, ariaLabel, spellCheck, id, testId]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => void editor?.commands.focus(),
      undo: () => editor && void undo(editor.state, editor.view.dispatch),
      redo: () => editor && void redo(editor.state, editor.view.dispatch),
    }),
    [editor],
  );

  const byId = useMemo(() => new Map(marks.map((m, i) => [m.id ?? `m${i}`, m])), [marks]);
  const markOf = useCallback((t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-mark-id]") : null), []);

  return (
    <div
      ref={rootRef}
      data-hl-root
      className={cn("relative text-[14px] leading-7 text-ink", className)}
      onMouseMove={(e) => {
        const el = markOf(e.target);
        const m = el ? byId.get(el.dataset.markId ?? "") : undefined;
        const host = rootRef.current?.getBoundingClientRect();
        if (!el || !m?.label || !host) return hover ? setHover(null) : undefined;
        const box = [...el.getClientRects()].find((r) => e.clientY >= r.top && e.clientY <= r.bottom) ?? el.getBoundingClientRect();
        const y = Math.round(box.top - host.top);
        const mid = el.dataset.markId ?? "";
        if (hover?.id !== mid || hover.y !== y) setHover({ id: mid, label: m.label, x: e.clientX - host.left, y });
      }}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        if (!window.getSelection()?.isCollapsed) return; // a text selection, not a click on a sentence
        const m = byId.get(markOf(e.target)?.dataset.markId ?? "");
        if (m) onMarkClick?.(m);
      }}
    >
      <EditorContent editor={editor} className={cn("rt-editor transition-opacity", dimmed && "opacity-60")} />
      {hover ? (
        <span
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md bg-gray-700 px-2 py-1 text-[12px] font-medium leading-4 text-white shadow-depth2"
          style={{ left: hover.x, top: hover.y - 6 }}
          role="tooltip"
        >
          {hover.label}
        </span>
      ) : null}
    </div>
  );
});
