"""A rewrite keeps the lines of its source, the formatted phrases, and a .docx keeps its look. No model, no LLM."""
import io
import sys
from pathlib import Path

import docx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "features" / "humanizer"))
import hz_core  # noqa: E402
import router  # noqa: E402
from litmus_engine.extract import extract  # noqa: E402

SRC = ("Why buses matter\n\n"
       "The city council approved the new budget on Tuesday. It adds 12 buses to the fleet and repairs 3 bridges.\n\n"
       "Faster trips for commuters downtown\nCheaper tickets for students\nCleaner air near schools\n\n"
       "Residents can read the full plan online. The council will vote again next year.")


def shape(t):
    return [sep for _, sep in hz_core.layout(t)]


def test_layout_joins_back_and_a_heading_is_its_own_sentence():
    assert "".join(a + b for a, b in hz_core.layout(SRC)) == SRC
    sents = hz_core.split_sentences(SRC)
    assert "".join(sents) == SRC
    assert sents[0] == "Why buses matter\n\n" and "Cheaper tickets for students\n" in sents


def test_text_wrapped_at_a_fixed_width_is_one_line():
    t = "The city council approved the new budget on Tuesday and it\nadds twelve buses to the fleet."
    assert len(hz_core.layout(t)) == 1
    assert hz_core.split_sentences(t) == [t]


def test_a_rewrite_with_the_same_lines_gets_the_separators_of_the_source():
    out = SRC.replace("approved", "passed").replace("\n\n", "\n")
    assert hz_core.fit_layout(SRC, out) == SRC.replace("approved", "passed")


def test_merged_paragraphs_are_split_again():
    out = ("The council passed the new budget on Tuesday. It adds 12 buses to the fleet and fixes 3 bridges. "
           "Commuters downtown get faster trips. Students get cheaper tickets. The air near schools gets cleaner. "
           "You can read the full plan online. The council votes again next year.")
    got = hz_core.fit_layout(SRC, out)
    assert shape(got) == shape(SRC)
    lines = [x for x, _ in hz_core.layout(got)]
    assert lines[0] == "Why buses matter"  # the model dropped the heading: it comes back
    assert lines[1].startswith("The council passed") and lines[1].endswith("3 bridges.")
    assert "tickets" in lines[3] and lines[5].startswith("You can read")


def test_split_paragraphs_are_joined_again():
    out = SRC.replace("Tuesday. It", "Tuesday.\n\nIt").replace("online. The", "online.\n\nThe")
    assert hz_core.fit_layout(SRC, out) == SRC


def test_a_heading_or_item_that_was_run_into_a_sentence_is_cut_out():
    out = SRC.replace("\n\n", " ").replace("\n", " ").replace("approved", "passed")
    assert hz_core.fit_layout(SRC, out) == SRC.replace("approved", "passed")


def test_a_rewrite_that_would_repeat_text_is_not_accepted():
    # the items are reworded and run together, so they cannot be told apart: no line may appear twice
    out = SRC.replace("\n\n", " ").replace("\n", " ").replace("Cheaper tickets for students", "Cheaper tickets for all students")
    got = hz_core.fit_layout(SRC, out)
    assert got is None or got.count("heaper tickets") == 1


def test_marks_that_the_model_added_go():
    out = SRC.replace("Why", "# Why").replace("Faster", "- Faster").replace("Cheaper", "- Cheaper").replace("Cleaner", "3. Cleaner")
    assert hz_core.fit_layout(SRC, out) == SRC


def test_a_lost_paragraph_is_not_accepted():
    a = "The council approved the budget after a long debate on Tuesday night in the old town hall building downtown."
    b = "Residents can read the whole plan online, and nobody in the city expects a surprise at the next vote in spring."
    assert hz_core.fit_layout(a + "\n\n" + b, "Short.") is None


def test_every_step_that_rewrites_keeps_the_layout(monkeypatch):
    class R:
        model = "m"
        content = "<text>" + SRC.replace("\n\n", " ").replace("\n", " ").replace("approved", "passed") + "</text>"
    monkeypatch.setattr(hz_core, "chat", lambda *a, **k: R)
    assert shape(hz_core.repair_meaning(SRC, SRC, [{"kind": "number", "line": "x"}])) == shape(SRC)
    assert shape(hz_core.claude_edit(SRC, SRC)["text"]) == shape(SRC)
    R.content = R.content[6:-7]
    assert shape(hz_core.rewrite(SRC, "plain")) == shape(SRC)


def test_a_sentence_rewrite_cannot_add_a_line_or_lose_a_formatted_phrase(monkeypatch):
    class R:
        data = {"items": [{"n": 1, "rewrites": ["The council passed the\nnew budget on Tuesday.", "They passed it on Tuesday, the new spending plan."]}]}
    monkeypatch.setattr(hz_core, "chat", lambda *a, **k: R)
    sents = ["The city council approved the new budget on Tuesday. "]
    assert len(hz_core.alternatives(SRC, sents)[0]) == 2
    token = hz_core.KEEP.set(("new budget",))
    try:
        assert hz_core.alternatives(SRC, sents)[0] == ["The council passed the new budget on Tuesday."]
        assert '"new budget"' in hz_core._phrase_rule(SRC) and hz_core._phrase_rule("Other text") == ""
    finally:
        hz_core.KEEP.reset(token)


def test_keep_takes_only_phrases_of_the_original():
    assert router.keep_phrases(["new budget", "new budget", "not in it", "", 'a "quote"'], SRC) == ["new budget"]
    assert router.keep_phrases(None, SRC) == []


def test_docx_layout():
    d = docx.Document()
    d.add_heading("The plan", 2)
    p = d.add_paragraph("  It adds ")
    p.add_run("12 buses").bold = True
    p.add_run(" and ")
    p.add_run("3 bridges").italic = True
    for t in ("First", "Second"):
        d.add_paragraph(t, style="List Number")
    d.add_paragraph("A point", style="List Bullet")
    d.add_paragraph("The end.")
    d.add_table(1, 2).rows[0].cells[0].text = "cell"
    buf = io.BytesIO(); d.save(buf)
    r = extract(buf.getvalue(), "a.docx")
    t = r["text"]
    assert t == "The plan\n\nIt adds 12 buses and 3 bridges\n\nFirst\nSecond\nA point\n\nThe end.\n\ncell | "
    assert [(x["line"], x["kind"], x.get("num")) for x in r["layout"]["lines"]] == [(0, "h2", None), (4, "ol", 1), (5, "ol", 2), (6, "ul", None)]
    assert [(t[s["start"]:s["end"]], s["kind"]) for s in r["layout"]["spans"]] == [("12 buses", "bold"), ("3 bridges", "italic")]
    assert t[r["paragraphs"][1]["start"]:r["paragraphs"][1]["end"]] == "It adds 12 buses and 3 bridges"
