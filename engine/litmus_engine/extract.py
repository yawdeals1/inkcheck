"""Text extraction from uploaded files: .txt, .md, .pdf (pypdf), .docx (python-docx).

Returns {"text", "format", "pages" or "paragraphs": [{index, start, end}], "chars", "words", "warnings"}.
Offsets index into the returned text. A .docx also gives "layout": the headings, list items and formatted phrases,
as {"lines": [{line, kind, level?, num?}], "spans": [{start, end, kind, href?}]} (line = index in text.split("\n")).
"""
import io
import re

from . import segment


class ExtractError(Exception):
    def __init__(self, code, message, status=422):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


TEXT_EXT = {"txt", "md", "markdown", "text"}
SUPPORTED = sorted(TEXT_EXT | {"pdf", "docx"})


def _decode(data):
    for enc in ("utf-8-sig", "utf-16") if data[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8-sig",):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            pass
    return data.decode("latin-1")


def _clean(t):
    t = t.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    t = re.sub(r"[ \t]+\n", "\n", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def _kind(filename, content_type):
    ext = (filename or "").rsplit(".", 1)[-1].lower() if "." in (filename or "") else ""
    if ext in TEXT_EXT or ext in ("pdf", "docx"):
        return ext
    ct = (content_type or "").lower()
    if "pdf" in ct:
        return "pdf"
    if "wordprocessingml" in ct:
        return "docx"
    if ct.startswith("text/"):
        return "txt"
    return ext or "unknown"


def _blocks(text, kind, extra=None):
    out = {"text": text, "format": kind, "chars": len(text), "words": len(segment.words(text))}
    out.update(extra or {})
    return out


def _docx_list(p, numbering):
    """(kind, level, numId) when the paragraph is a list item, else None. The list can come from the paragraph or its style."""
    from docx.oxml.ns import qn
    num_id = level = None
    style = p.style
    props = [p._p.pPr]
    while style is not None:
        props.append(style.element.find(qn("w:pPr")))
        style = style.base_style
    for ppr in props:
        num = ppr.find(qn("w:numPr")) if ppr is not None else None
        if num is None:
            continue
        i, n = num.find(qn("w:ilvl")), num.find(qn("w:numId"))
        level = int(i.get(qn("w:val"))) if level is None and i is not None else level
        num_id = n.get(qn("w:val")) if num_id is None and n is not None else num_id
    name = (p.style.name or "") if p.style is not None else ""
    if num_id == "0" or (num_id is None and not name.startswith(("List Bullet", "List Number"))):
        return None
    kind = "ol" if name.startswith("List Number") else "ul"
    level = level or 0
    if num_id is not None and numbering is not None:
        num = next((x for x in numbering.findall(qn("w:num")) if x.get(qn("w:numId")) == num_id), None)
        ref = num.find(qn("w:abstractNumId")) if num is not None else None
        for a in numbering.findall(qn("w:abstractNum")) if ref is not None else []:
            if a.get(qn("w:abstractNumId")) != ref.get(qn("w:val")):
                continue
            for lvl in a.findall(qn("w:lvl")):
                fmt = lvl.find(qn("w:numFmt"))
                if lvl.get(qn("w:ilvl")) == str(level) and fmt is not None:
                    kind = "ul" if fmt.get(qn("w:val")) in ("bullet", "none") else "ol"
    return kind, min(level, 5), num_id or name


def _docx_runs(p):
    """(text, set of kinds, href) for each run, links included."""
    from docx.text.hyperlink import Hyperlink
    out = []
    for item in p.iter_inner_content():
        link = isinstance(item, Hyperlink)
        for r in item.runs if link else [item]:
            f, kinds = r.font, set()
            named = r.style.font if r.style is not None else None
            on = lambda k: getattr(f, k) if getattr(f, k) is not None else getattr(named, k, None)
            for k, kind in (("bold", "bold"), ("italic", "italic"), ("strike", "strike"), ("subscript", "sub"), ("superscript", "sup")):
                if on(k):
                    kinds.add(kind)
            if on("underline") and not link:
                kinds.add("underline")
            out.append((r.text, kinds, item.url if link and item.url else None))
    return out


def _docx_text(d):
    """(text, paragraph spans, layout). Paragraphs have a blank line between them; the items of one list do not."""
    from docx.table import Table
    try:
        numbering = d.part.numbering_part.element
    except Exception:  # the file has no lists
        numbering = None
    text, paras, lines, spans, counts, last_list = "", [], [], [], {}, None
    for block in d.iter_inner_content():
        if isinstance(block, Table):
            rows = [" | ".join(" ".join(c.text.split()) for c in row.cells) for row in block.rows]
            for r in (r for r in rows if r.strip(" |")):
                text += ("\n\n" if text else "") + r
                paras.append({"index": len(paras), "start": len(text) - len(r), "end": len(text)})
            last_list = None
            continue
        runs = _docx_runs(block)
        raw = "".join(t for t, _, _ in runs)
        body = raw.strip()
        if not body:
            continue
        name = ((block.style.name or "") if block.style is not None else "").lower()
        item = _docx_list(block, numbering)
        head = re.match(r"(?:heading (\d)|title$)", name)
        if text:
            text += "\n" if item and last_list else "\n\n"
        start, line = len(text), text.count("\n")
        if head:
            lines.append({"line": line, "kind": f"h{min(3, int(head.group(1) or 1))}"})
        elif item:
            kind, level, key = item
            for k in [k for k in counts if k[0] == key and k[1] > level]:
                del counts[k]
            counts[key, level] = counts.get((key, level), 0) + 1
            lines.append({"line": line, "kind": kind, "level": level, **({"num": counts[key, level]} if kind == "ol" else {})})
        elif "quote" in name:
            lines += [{"line": line + k, "kind": "quote"} for k in range(body.count("\n") + 1)]
        last_list = item
        text += body
        pos = start - (len(raw) - len(raw.lstrip()))
        for t, kinds, href in runs:
            a, b = max(start, pos), min(len(text), pos + len(t))
            pos += len(t)
            if a < b:
                spans += [{"start": a, "end": b, "kind": k} for k in sorted(kinds)]
                spans += [{"start": a, "end": b, "kind": "link", "href": href}] if href else []
        paras.append({"index": len(paras), "start": start, "end": len(text)})
    return text, paras, {"lines": lines, "spans": spans}


def extract(data: bytes, filename: str = "", content_type: str = ""):
    kind = _kind(filename, content_type)
    if kind not in SUPPORTED:
        raise ExtractError("unsupported_file_type", f"Supported file types: {', '.join(SUPPORTED)}.", 415)
    warnings = []
    if kind in TEXT_EXT:
        text = _clean(_decode(data))
        paras = [{"index": p.paragraph, "start": p.start, "end": p.end} for p in segment.paragraphs(text)]
        res = _blocks(text, "md" if kind in ("md", "markdown") else "txt", {"paragraphs": paras})
    elif kind == "pdf":
        try:
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted:
                try:
                    reader.decrypt("")
                except Exception:
                    raise ExtractError("extraction_failed", "The PDF is encrypted.")
            parts, pages, pos = [], [], 0
            for i, page in enumerate(reader.pages):
                t = _clean(page.extract_text() or "")
                if parts:
                    pos += 2  # the "\n\n" between pages
                pages.append({"index": i, "start": pos, "end": pos + len(t)})
                parts.append(t)
                pos += len(t)
            text = "\n\n".join(parts)
        except ExtractError:
            raise
        except Exception as e:
            raise ExtractError("extraction_failed", f"Could not read the PDF ({type(e).__name__}).")
        if not text.strip():
            warnings.append("no_text_layer")  # scanned PDF: no OCR in this version
        res = _blocks(text, "pdf", {"pages": pages})
    else:  # docx
        try:
            import docx
            d = docx.Document(io.BytesIO(data))
            text, paras, look = _docx_text(d)
        except Exception as e:
            raise ExtractError("extraction_failed", f"Could not read the DOCX file ({type(e).__name__}).")
        res = _blocks(text, "docx", {"paragraphs": paras, "layout": look})
    if not res["text"].strip():
        msg = "No text found in the file."
        if kind == "pdf":
            msg += " Scanned PDFs need OCR, which this version does not do."
        raise ExtractError("empty_document", msg)
    res["warnings"] = warnings
    return res
