"""Document decision: Vanguard + style (combiner.py) and a second detector (tropa-mini) -> P(AI) and confidence.

Why: on short texts of 2026 the combiner alone gave 4.4% of human texts a high-confidence AI score (the old
benchmark said 0.9%) and missed most humanized AI text. The two detectors make different mistakes.
data/ensemble.json (written by scripts/fit_ensemble.py) holds two small logistic maps:
  both    the combiner score and the second detector's margin
  single  the combiner score alone, for a run without the second detector
Confidence cutoffs are quantiles of the test texts: 1% / 5% of the human texts for "ai", 1% / 5% of the AI
texts for "human".
"""
import json
from functools import lru_cache

from . import config
from .calibration import sigmoid

FILE = config.DATA_DIR / "ensemble.json"


@lru_cache(maxsize=1)
def load():
    return json.loads(FILE.read_text()) if FILE.exists() else None


def decide(c_score, second=None):
    """{p, score, thresholds, detector}, or None when ensemble.json is missing. `second` None = no second detector."""
    d = load()
    if d is None or c_score is None:
        return None
    name = "single" if second is None else "both"
    m, lim = d[name], d["clip"]
    cut = lambda x: max(-lim, min(lim, float(x)))
    z = m["intercept"] + m["coef"][0] * cut(c_score) + (m["coef"][1] * cut(second) if second is not None else 0.0)
    return {"p": min(0.995, max(0.005, sigmoid(z))), "score": z, "thresholds": m["thresholds"],
            "detector": "vanguard+style" + ("+tropa-mini" if second is not None else "")}


def confidence(d, cls):
    p, t = d["p"], d["thresholds"]
    if cls == "ai":
        return "high" if p >= t["ai_high"] else "moderate" if p >= t["ai_moderate"] else "uncertain"
    if cls == "human":
        return "high" if p <= t["human_high"] else "moderate" if p <= t["human_moderate"] else "uncertain"
    return None


def version():
    d = load()
    return f"ensemble-{d['fitted']}" if d else None
