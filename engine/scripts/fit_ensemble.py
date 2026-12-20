"""Fit data/ensemble.json: combiner score + second detector margin -> P(AI), with confidence cutoffs.

Input: a JSONL file, one text per line: {"id", "y" (1 = AI), "view" ("short" or "full"), "kind", "text",
"vanguard" (logit), "second" (margin)}. Score the texts after textclean.normalize.
    python scripts/fit_ensemble.py scored.jsonl
The texts themselves are not in the repo: several sources do not allow it. The 2026-12-20 fit used
wasitaigeneratedcom/ai-detector-benchmark-2026-09, textsightai/ai-text-detection-benchmark-2026 and FineWeb pages
from 2017-2021. The reported rates are out of fold: 5 folds by source text, so a text and its short crop stay together.
"""
import hashlib, json, sys
from datetime import date
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from litmus_engine import combiner, ensemble  # noqa: E402

CLIP = 12.0


def weights(y):
    return np.where(y == 1, 0.5 / (y == 1).sum(), 0.5 / (y == 0).sum()) * len(y)


def cutoffs(p, y):
    return dict(ai_high=float(np.quantile(p[y == 0], 0.99)), ai_moderate=float(np.quantile(p[y == 0], 0.95)),
                human_high=float(np.quantile(p[y == 1], 0.01)), human_moderate=float(np.quantile(p[y == 1], 0.05)))


def main():
    R = [json.loads(l) for l in open(sys.argv[1], encoding="utf8")]
    y = np.array([r["y"] for r in R]); kind = np.array([r["kind"] for r in R])
    A = np.array([combiner.score(r["text"], r["vanguard"]) for r in R]); S = np.array([r["second"] for r in R])
    fold = np.array([int(hashlib.md5(("f" + r["id"]).encode()).hexdigest(), 16) % 5 for r in R])
    out = dict(version=1, fitted=str(date.today()), clip=CLIP, second_model="wasitaigeneratedcom/tropa-mini-ai-text-detector",
               texts={k: int((kind == k).sum()) for k in sorted(set(kind))},
               holdout="rates are out of fold (5 folds by source text); shipped maps fitted on all texts")
    for name, X in (("single", np.c_[A]), ("both", np.c_[A, S])):
        X = np.clip(X, -CLIP, CLIP)
        p, hi = np.zeros(len(y)), np.zeros(len(y), bool)
        for f in range(5):
            tr, te = fold != f, fold == f
            m = LogisticRegression().fit(X[tr], y[tr], sample_weight=weights(y[tr]))
            p[te] = m.predict_proba(X[te])[:, 1]
            hi[te] = p[te] >= cutoffs(m.predict_proba(X[tr])[:, 1], y[tr])["ai_high"]
        m = LogisticRegression().fit(X, y, sample_weight=weights(y))
        share = lambda q: dict(ai=round(float((p[q] >= 0.5).mean()), 4), ai_high=round(float(hi[q].mean()), 4))
        out[name] = dict(coef=[round(float(c), 6) for c in m.coef_[0]], intercept=round(float(m.intercept_[0]), 6),
                         thresholds={k: round(v, 4) for k, v in cutoffs(m.predict_proba(X)[:, 1], y).items()},
                         auc=round(float(roc_auc_score(y, p)), 4),
                         flagged=dict(all_human=share(y == 0), all_ai=share(y == 1), **{k: share(kind == k) for k in sorted(set(kind))}))
    ensemble.FILE.write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
