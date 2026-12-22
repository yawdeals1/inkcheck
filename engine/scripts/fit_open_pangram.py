"""Fit data/open_pangram.json from the published scores of Pangram's open Llama model and of Pangram 3.2.

    git clone https://github.com/pangramlabs/EditLens && python scripts/fit_open_pangram.py EditLens/data
Two maps of the log-odds of the open model's score:
  scan       P(AI text), human against AI texts. P = 0.5 is set at score SCAN_CUT: the open model gives polished human
             articles scores up to about 0.3 (human_detectors), so the natural cut (about 0.1) called 40% of them AI.
  humanizer  P(Pangram 3.2 flags it, score >= 0.1), AI and AI-edited texts only. Strict on purpose.
Fit: val, test and RAID. Held out: test_enron, test_llama; human_detectors was used to choose SCAN_CUT.
Data: CC BY-NC-SA 4.0.
"""
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score

DATA = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / "data" / "open_pangram.json"
S, P = "editlens_Llama-3.2-3B_score", "pangram_v3.2_score"
FLAG, GOAL, SCAN_CUT = 0.1, 0.1, 0.33
TRAIN, TEST = ["val", "test", "raid_10k"], ["test_enron", "test_llama", "human_detectors", "nonnative_english"]


def read(names):
    return pd.concat([pd.read_csv(DATA / f"{n}.csv", usecols=["label", S, P]).assign(src=n) for n in names])


def odds(s):
    s = np.clip(s, 1e-6, 1 - 1e-6)
    return np.log(s / (1 - s))


def fit(d, y):
    w = 1 / d.groupby(["src", "label"])[S].transform("size")  # each source and class counts the same
    m = LogisticRegression(C=1e6).fit(odds(d[[S]].to_numpy()), y, sample_weight=w / w.mean())
    return float(m.coef_[0][0]), float(m.intercept_[0])


def prob(d, m):
    return 1 / (1 + np.exp(-(m[1] + m[0] * odds(d[S].to_numpy()))))


tr, te = read(TRAIN), read(TEST)
out = dict(version=2, fitted=str(date.today()), model="pangram/editlens_Llama-3.2-3B", fit_on=TRAIN, tested_on=TEST)

a = tr[tr.label != -1]
coef, _ = fit(a, a.label == 1)
m = (coef, -coef * float(odds(np.array([SCAN_CUT]))[0]))
p, y = prob(a, m), (a.label == 1).to_numpy()
t = dict(ai_high=max(.9, float(np.quantile(p[~y], .999))), ai_moderate=max(.65, float(np.quantile(p[~y], .99))),
         human_high=min(.05, float(np.quantile(p[y], .01))), human_moderate=min(.35, float(np.quantile(p[y], .05))))
rates = {}
for src, g in te.groupby("src"):
    for lab, name in ((0, "human"), (-1, "ai_edited"), (1, "ai")):
        q = prob(g[g.label == lab], m)
        if len(q):
            rates[f"{src}:{name}"] = dict(n=len(q), ai=round(float((q >= .5).mean()), 4), ai_high=round(float((q >= t["ai_high"]).mean()), 4))
out["scan"] = dict(coef=round(m[0], 6), intercept=round(m[1], 6), score_at_half=SCAN_CUT,
                   thresholds={k: round(v, 4) for k, v in t.items()}, called_ai=rates)

a, b = tr[tr.label != 0], te[te.label != 0]
m = fit(a, a[P] >= FLAG)
p, y = prob(b, m), (b[P] >= FLAG).to_numpy()
out["humanizer"] = dict(coef=round(m[0], 6), intercept=round(m[1], 6), goal=GOAL,
                        score_at_goal=round(float(1 / (1 + np.exp(-(np.log(GOAL / (1 - GOAL)) - m[1]) / m[0]))), 5),
                        held_out=dict(texts=len(b), auc=round(float(roc_auc_score(y, p)), 4), under_goal=int((p < GOAL).sum()),
                                      passed_pangram_under_goal=round(float((~y[p < GOAL]).mean()), 3)))
OUT.write_text(json.dumps(out, indent=1) + "\n")
print(json.dumps(out, indent=1))
