"""The two-detector document decision."""
import pytest

from litmus_engine import detect as D, ensemble

TEXT = ("The river rose after the long rain and the town watched it climb the stone wall. "
        "The men did not sleep that night, and by morning the floor of the mill was under water. "
        "Nobody had seen it so high since the bridge was built, and nobody wanted to see it again.")


class Two:
    def __init__(self, second):
        self.second = second

    def count_tokens(self, texts):
        return [len(t.split()) for t in texts]

    def score_logits(self, texts):
        return [0.0] * len(texts)

    def score_second(self, texts):
        return None if self.second is None else [self.second] * len(texts)


def test_second_detector_moves_the_result():
    lo, hi, off = (D.detect(TEXT, {}, backend=Two(v))["document"] for v in (-8.0, 8.0, None))
    assert lo["ai_probability"] < off["ai_probability"] < hi["ai_probability"]
    assert hi["detector"].endswith("+tropa-mini") and off["detector"] == "vanguard+style"


@pytest.mark.parametrize("name", ["single", "both"])
def test_fit_is_sane(name):
    m = ensemble.load()[name]
    t = m["thresholds"]
    assert all(c > 0 for c in m["coef"])
    assert t["human_high"] < t["human_moderate"] < 0.5 < t["ai_moderate"] < t["ai_high"] < 1
    assert m["flagged"]["all_human"]["ai_high"] < 0.02  # out of fold
