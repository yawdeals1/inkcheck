"""Clean-up before scoring: typography and bylines must not move a score."""
from litmus_engine import combiner, detect as D, textclean

BODY = ("I'm sure the river rose after the long rain and the town watched it climb the stone wall. "
        "The men didn't sleep that night, and by morning the mill's floor was under water. "
        "Nobody had seen it so high since the bridge was built, and nobody wanted to see it again.")
BYLINE = "Jane Doe is Founder at Acme (acme.com)."


class Recorder:
    def __init__(self):
        self.seen = []

    def count_tokens(self, texts):
        return [len(t.split()) for t in texts]

    def score_logits(self, texts):
        self.seen += texts
        return [5.0 if "Acme" in t else -3.0 for t in texts]


def test_quotes_give_the_same_style_counts():
    assert combiner.style_features(BODY) == combiner.style_features(BODY.replace("'", "\u2019"))


def test_normalize():
    assert textclean.normalize("\u201cI\u2019m\u00a0here\u201d\u200b\u2026") == '"I\'m here"...'
    assert textclean.normalize("a \u2014 b") == "a \u2014 b"  # a dash is the writer's choice


def test_byline_does_not_count():
    r = D.detect(BODY + "\n\n" + BYLINE, {}, backend=Recorder())
    assert r["document"]["raw_logit"] == -3.0
    assert [s["excluded"] for s in r["sentences"]] == [False, False, False, True]
    text = BODY + "\n\n" + BYLINE
    assert all(text[s["start"]:s["end"]] == s["text"] for s in r["sentences"])
    plain = D.detect(BODY, {}, backend=Recorder())
    assert r["document"] == plain["document"]


def test_byline_rules():
    yes = [BYLINE, "By Jane Doe", "\u2014 Jane Doe", "Jane Doe, CEO of Acme", "About the author"]
    no = ["The river is wide and deep.", "By the end of May, we had left.",
          "Abraham Lincoln was the president of the United States.", "I think every owner should check this."]
    assert all(textclean.is_byline(t) for t in yes)
    assert not any(textclean.is_byline(t) for t in no)
    assert textclean.byline_paragraphs([BYLINE]) == set()  # never the only paragraph


def test_short_body_keeps_the_byline():
    short = "word " * 39 + "word."
    text = short + "\n\n" + "Jane Doe is the founder and owner at Acme, a company that makes useful things for people."
    assert D.body_text(text, D.segment.paragraphs(text)) == (text, set())
