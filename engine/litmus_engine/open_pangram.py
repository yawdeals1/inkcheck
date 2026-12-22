"""Pangram's open model (EditLens, Llama-3.2-3B): how likely is it that Pangram flags this text?

NON-COMMERCIAL: weights and data are CC BY-NC-SA 4.0 (https://huggingface.co/pangram/editlens_Llama-3.2-3B). Off
unless LITMUS_OPEN_PANGRAM=1. Turn it off before Inkcheck is sold or used in paid work.

The model gives 4 buckets (0 = human ... 3 = AI); `score` is the mean bucket / 3, as in Pangram's inference.py.
data/open_pangram.json (scripts/fit_open_pangram.py) holds two maps of the score:
  scan       P(AI text), for the document result of a scan; 0.5 is at score 0.33, so polished human articles stay human
  humanizer  P(Pangram 3.2 flags the text), fitted on AI and AI-edited texts only: strict, because a low score proves
             less when the text started as AI
"""
import json
import logging
import math
import re
from functools import lru_cache

from . import config
from .calibration import sigmoid

log = logging.getLogger("litmus.open_pangram")
FILE = config.DATA_DIR / "open_pangram.json"
_state = {"tok": None, "model": None, "error": None}
_STARTS = ("Sure", "Here", "Abstract", "Title", "I'm happy to help", "Certainly")


def clean(text):
    """The clean-up of Pangram's preprocess.py. The model was trained on this form: lower case, one line."""
    import emoji

    text = emoji.demojize(text)
    if "</think>" in text:
        text = text.split("</think>")[1].strip()
    paras = [p for p in text.split("\n") if p.strip()]
    if len(paras) > 1:
        first = emoji.replace_emoji(re.sub(r"^[^a-zA-Z0-9]*", "", paras[0]), "")
        if first.startswith(_STARTS):
            text = "\n".join(paras[1:])
    return re.sub(r"\s+", " ", text.lower()).strip()


def load_locked(device):
    """Called by model.ensure_loaded with the model lock held. A failure is kept in status(); the engine goes on."""
    if not config.OPEN_PANGRAM_ENABLED or _state["model"] is not None or _state["error"]:
        return
    try:
        import torch
        from peft import PeftModel
        from transformers import AutoModelForSequenceClassification, AutoTokenizer, BitsAndBytesConfig

        class NormedLinear(torch.nn.Module):  # the head of Pangram's train.py
            def __init__(self, hidden, labels, device=None):
                super().__init__()
                self.norm = torch.nn.LayerNorm(hidden, device=device)
                self.linear = torch.nn.Linear(hidden, labels, bias=False, device=device)

            def forward(self, x):
                return self.linear(self.norm(x.to(self.linear.weight.dtype)))

        base, repo, cache = config.OPEN_PANGRAM_BASE, config.OPEN_PANGRAM_REPO, str(config.MODEL_CACHE)
        tok = AutoTokenizer.from_pretrained(base, cache_dir=cache)
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        tok.padding_side = "left"
        q = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16)
        m = AutoModelForSequenceClassification.from_pretrained(base, num_labels=4, quantization_config=q,
                                                               device_map={"": device}, cache_dir=cache,
                                                               use_kernels=False)  # they need the network
        m.config.pad_token_id = tok.pad_token_id
        m.score = NormedLinear(m.config.hidden_size, 4, device=device)
        m = PeftModel.from_pretrained(m, repo, cache_dir=cache)
        _state.update(tok=tok, model=m.eval())
        log.info("open Pangram model loaded on %s", device)
    except Exception as e:
        _state["error"] = f"{type(e).__name__}: {e}"
        log.exception("open Pangram model not loaded; using the other detectors")


def loaded():
    return _state["model"] is not None


def score_locked(texts, batch=8):
    """Score 0-1 for each text (the first 1024 tokens). The caller holds the model lock."""
    import torch

    tok, m = _state["tok"], _state["model"]
    texts = [clean(t) for t in texts]
    order, out = sorted(range(len(texts)), key=lambda i: len(texts[i])), [0.0] * len(texts)
    with torch.inference_mode():
        for a in range(0, len(order), batch):
            idx = order[a:a + batch]
            enc = tok([texts[i] for i in idx], truncation=True, max_length=1024, padding=True, return_tensors="pt")
            enc = {k: enc[k].to(m.device) for k in ("input_ids", "attention_mask")}
            p = torch.softmax(m(**enc).logits.double(), dim=1)
            s = (p * torch.arange(4, device=p.device)).sum(1) / 3
            for i, v in zip(idx, s.cpu().tolist()):
                out[i] = float(v)
    return out


@lru_cache(maxsize=1)
def fit():
    return json.loads(FILE.read_text())


def log_odds(score):
    s = min(1 - 1e-6, max(1e-6, float(score)))
    return math.log(s / (1 - s))


def probability(score, use="scan"):
    m = fit()[use]
    return min(0.995, max(0.005, sigmoid(m["intercept"] + m["coef"] * log_odds(score))))


def decide(score):
    """The document decision of a scan, in the form of ensemble.decide."""
    return {"p": probability(score), "score": log_odds(score), "thresholds": fit()["scan"]["thresholds"],
            "detector": "open-pangram"}


def version():
    return f"open-pangram-{fit()['fitted']}" if config.OPEN_PANGRAM_ENABLED else None


def status():
    return {"repo": config.OPEN_PANGRAM_REPO, "enabled": config.OPEN_PANGRAM_ENABLED, "loaded": loaded(),
            "error": _state["error"], "license": "CC BY-NC-SA 4.0 (non-commercial)"}
