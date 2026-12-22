"""Pangram's open model as the judge: score map, passages, the humanizer objective and the fallback."""
import sys
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ENGINE), str(ENGINE / "features" / "humanizer")]
import hz_core  # noqa: E402
from litmus_engine import detect as D, open_pangram as op  # noqa: E402
from test_ensemble import TEXT, Two  # noqa: E402


def fake(monkeypatch, fn):
    monkeypatch.setattr(hz_core.backend, "score_open_pangram", lambda texts: [fn(t) for t in texts])


@pytest.mark.parametrize("use", ["scan", "humanizer"])
def test_map_rises_with_the_score(use):
    p = [op.probability(s, use) for s in (0.0, 0.01, 0.05, 0.2, 0.6, 1.0)]
    assert p == sorted(p) and p[0] < 0.05 and p[-1] > 0.95
    t = op.fit()["scan"]["thresholds"]
    assert t["human_high"] < t["human_moderate"] < 0.5 < t["ai_moderate"] < t["ai_high"] < 1


def test_the_humanizer_map_is_stricter():
    assert op.probability(0.05, "humanizer") > op.probability(0.05, "scan")


def test_clean_is_pangrams_form():
    pytest.importorskip("emoji")
    assert op.clean("Here is the text:\n\nHello   World\nAgain \U0001F600") == "hello world again :grinning_face:"


def test_windows_join_a_short_tail_and_keep_every_word():
    para = "One two three four five six seven eight nine ten. " * 25  # 250 words
    text = "\n\n".join([para.strip()] * 3 + ["A short last line of ten words sits here now okay."])
    wins = hz_core.judge_windows(text)
    assert len(wins) == 3 and " ".join(wins).split() == text.split()


def test_one_bad_passage_fails_the_whole_text(monkeypatch):
    good, bad = "Good words here now. " * 70, "Robot words here now. " * 70
    fake(monkeypatch, lambda t: 0.9 if "Robot" in t else 0.002)
    assert hz_core.full_scan(good)["class"] == "human"
    r = hz_core.full_scan(good.strip() + "\n\n" + bad.strip())
    assert r["class"] == "ai" and r["judge"] == "open-pangram"


def test_detect_uses_it_and_falls_back(monkeypatch):
    class Three(Two):
        def __init__(self, s):
            super().__init__(8.0)
            self.s = s

        def score_open_pangram(self, texts):
            return None if self.s is None else [self.s] * len(texts)

    lo, hi, off = (D.detect(TEXT, {}, backend=Three(s))["document"] for s in (0.003, 0.9, None))
    assert lo["ai_probability"] < 0.1 and hi["ai_probability"] > 0.9 and hi["detector"] == "open-pangram"
    assert off["detector"].endswith("+tropa-mini") and off["open_pangram_score"] is None


def test_search_goes_on_until_the_stricter_target(monkeypatch):
    fake(monkeypatch, lambda t: min(0.9, 0.004 + 0.02 * t.count("delve")))
    text = "We delve into it all today. " * 2 + "The rest of this is plain and short. " * 3
    monkeypatch.setattr(hz_core, "alternatives", lambda t, s, n=4: [[x.strip().replace("delve", "look")] for x in s])
    monkeypatch.setattr(hz_core, "pick_sentences", lambda s, idx, cap: idx)
    r = hz_core.sentence_search(text)
    assert hz_core.goal_p() == hz_core.JUDGE_TARGET
    assert "delve" not in r["text"] and r["after"]["p"] < hz_core.JUDGE_TARGET


def test_polished_human_writing_is_not_called_ai():
    """Published scores of six human magazine articles; the first version of the map called four of them AI."""
    assert all(op.probability(s) < 0.5 for s in (0.0545, 0.3199, 0.2578, 0.1883, 0.1743, 0.1265))
    c = op.fit()["scan"]["called_ai"]
    assert c["human_detectors:human"]["ai"] < 0.05 and c["nonnative_english:human"]["ai"] < 0.08  # measured: 6.6% of 91
    assert c["human_detectors:ai"]["ai"] > 0.95
