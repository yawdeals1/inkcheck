"""Natural rewrite without its model and without a language model."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "features" / "humanizer"))
import hz_core  # noqa: E402
import natural  # noqa: E402

TEXT = ("I build websites for solo attorneys at Vaunra, and most of these sites have 10 to 20 pages. A solo attorney in a "
        "mid-sized town cannot outspend a big firm on ads. Ahrefs found that the top page gets about 58% fewer clicks when "
        "an AI Overview shows up, so the page a visitor does reach has to work harder.")
GOOD = TEXT.replace("I build websites", "I make sites").replace("cannot outspend", "can't outspend")


@pytest.fixture(autouse=True)
def _off():
    yield
    natural.set_writer(None)


@pytest.fixture
def scores(monkeypatch):
    monkeypatch.setattr(hz_core, "score_many", lambda ts: [{"key": float(len(t)), "p": 0.5, "score": 0.0} for t in ts])


def test_number_issues():
    assert natural.number_issues(TEXT, GOOD) == []
    assert natural.number_issues(TEXT, GOOD.replace("58%", "most")) == ["The number 58 is missing."]
    assert natural.number_issues(TEXT, GOOD.replace("mid-sized town", "town of 100,000 people")) == ["The number 100000 is not in your text."]
    assert natural.number_issues("Ten pages, one step.", "10 pages, 1 step.") == []


def test_unusable_rewrites_are_dropped():
    assert natural.usable(TEXT, GOOD, True)
    assert not natural.usable(TEXT, GOOD, False)          # cut off
    assert not natural.usable(TEXT, "Too short.", True)
    assert not natural.usable(TEXT, GOOD + " \u8fd9\u662f\u4e2d\u6587\u6587\u672c", True)


def test_long_text_keeps_its_layout_and_never_mixes_in_the_original():
    para = " ".join(["Plain words make a page easy to read for most people."] * 20)
    text = "A short title\n\n" + "\n\n".join([para] * 4)
    natural.set_writer(lambda parts, n: [[(p.replace("easy", f"simple{i}"), True) for i in range(n)] for p in parts])
    out = natural.assemble(text, 3)
    assert len(out) == 3 and all(v.count("\n\n") == text.count("\n\n") and "easy" not in v for v in out)
    natural.set_writer(lambda parts, n: [[(p, True)] if k else [("no", True)] for k, p in enumerate(parts)])
    assert natural.assemble(text, 3) == []


def test_versions_with_fewer_problems_come_first(monkeypatch, scores):
    bad = GOOD.replace("I make sites", "My team makes sites")
    natural.set_writer(lambda parts, n: [[(bad, True), (GOOD, True)]])
    monkeypatch.setattr(hz_core, "meaning_points", lambda t: [{"point": "p", "quote": "q"}])
    monkeypatch.setattr(hz_core, "check_meaning", lambda o, t, p: {"total": 1, "kept": 1, "issues": []})
    monkeypatch.setattr(natural, "added_claims", lambda o, t: ["Not in your text: My team"] if "team" in t else [])
    r = natural.rewrite(TEXT)
    assert r["checked"] and [v["text"] for v in r["versions"]] == [GOOD, bad]
    assert r["versions"][0]["issues"] == [] and r["versions"][1]["issues"]


@pytest.mark.parametrize("broken", ["meaning_points", "check_meaning"])
def test_a_failed_check_is_never_shown_as_checked(monkeypatch, scores, broken):
    natural.set_writer(lambda parts, n: [[(GOOD.replace("58%", "most"), True)]])
    monkeypatch.setattr(hz_core, "meaning_points", lambda t: [{"point": "p", "quote": "q"}])
    monkeypatch.setattr(natural, "added_claims", lambda o, t: [])
    monkeypatch.setattr(hz_core, broken, lambda *a: (_ for _ in ()).throw(RuntimeError("no key")))
    r = natural.rewrite(TEXT)
    assert not r["checked"] and r["versions"][0]["checked"] is False
    assert r["versions"][0]["issues"] == ["The number 58 is missing."]  # the number check needs no language model


def test_added_claims_need_evidence(monkeypatch):
    class R:
        data = {"added": [{"quote": "My team"}, {"quote": "words that are not there"}, {"quote": "10 to 20 pages"}, "junk", {"quote": None}]}

    monkeypatch.setattr(hz_core, "_judge", lambda *a: R())
    assert natural.added_claims(TEXT, GOOD + " My team helps.") == ["Not in your text: \u201cMy team\u201d"]
