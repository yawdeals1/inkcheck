"""Clean-up before scoring. The text that the user sees, and every offset, stays as it was.

1. normalize(): typography that a word processor or a web page changes by itself (curly quotes, no-break spaces,
   invisible characters) must not change a score. The detector reads "I’m" and "I'm" very differently.
2. byline_paragraphs(): a line such as "Jane Doe is Founder at Acme (acme.com)." says who wrote the text. It is not
   part of the writing, so it does not count in the document score.

Dashes, emoji and markdown are left alone on purpose: the writer (or the AI) chose them.
"""
import re

_MAP = {}
_MAP.update(dict.fromkeys(map(ord, "\u2018\u2019\u201a\u201b\u02bc\u2032\u00b4\uff07"), "'"))
_MAP.update(dict.fromkeys(map(ord, "\u201c\u201d\u201e\u201f\u2033\uff02"), '"'))
_MAP.update(dict.fromkeys(map(ord, "\u00a0\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000"), " "))
_MAP.update(dict.fromkeys(map(ord, "\u00ad\u200b\u200c\u200d\u2060\ufeff\u200e\u200f"), None))  # invisible
_MAP[0x2026] = "..."


def normalize(text):
    """The text as the detector reads it. The length can change: use it on the text to score, never for offsets."""
    return text.translate(_MAP)


MAX_BYLINE_WORDS = 45
_W = r"[A-Z\u00c0-\u00de][\w'\u2019.\-]*"
_NAME = rf"{_W}(?:\s+(?:{_W}|de|da|del|van|von|der|bin|al)){{1,4}}"
_ROLE = (r"(?:co-?founder|founder|ceo|cto|cfo|coo|cmo|owner|partner|president|director|manager|editor|writer|author|"
         r"journalist|reporter|columnist|contributor|attorney|lawyer|consultant|strategist|professor|lecturer|"
         r"researcher|engineer|designer|developer|analyst|specialist|head|lead|chief|principal|vp|vice president)")
_BYLINE = [
    re.compile(rf"^{_NAME}\s+(?:is|works|serves)\b[^.!?]{{0,60}}?\b{_ROLE}\b", re.S),        # X is (a) Founder at Y
    re.compile(rf"^(?:[-\u2013\u2014]\s*)?{_NAME}\s*(?:,|\||[-\u2013\u2014])\s*[^.!?]{{0,40}}?\b{_ROLE}\b", re.S),  # X, CEO of Y
    re.compile(rf"^(?:[Ww]ritten\s+by|[Bb]y|BY|[Pp]osted\s+by|[Aa]uthor:)\s+{_NAME}\s*(?:$|[,|.\n(])"),   # By X
    re.compile(rf"^[-\u2013\u2014]\s*{_NAME}\s*$"),                                              # - X
    re.compile(r"^[Aa]bout\s+the\s+[Aa]uthor\b"),
]
# the role words may have any case, the name may not
_BYLINE[0] = re.compile(_BYLINE[0].pattern.replace(_ROLE, f"(?i:{_ROLE})"), re.S)
_BYLINE[1] = re.compile(_BYLINE[1].pattern.replace(_ROLE, f"(?i:{_ROLE})"), re.S)


def is_byline(paragraph):
    p = paragraph.strip()
    return 0 < len(p.split()) <= MAX_BYLINE_WORDS and any(r.match(p) for r in _BYLINE)


def byline_paragraphs(paragraph_texts):
    """Indexes of byline paragraphs. Only the last paragraph or the first two (title, then byline) can be one, and
    never the only paragraph of the text."""
    n = len(paragraph_texts)
    if n < 2:
        return set()
    out = {n - 1} if is_byline(paragraph_texts[-1]) else set()
    for i in (0, 1):
        if i < n - 1 and re.match(r"^(?:[Ww]ritten\s+by|[Bb]y|BY|[Pp]osted\s+by|[Aa]uthor:)\s", paragraph_texts[i].strip()) \
                and len(paragraph_texts[i].split()) <= 12 and is_byline(paragraph_texts[i]):
            out.add(i)
    return out
