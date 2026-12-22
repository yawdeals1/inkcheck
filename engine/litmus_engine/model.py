"""Vanguard model: lazy load, one inference at a time, MPS with CPU fallback.

score_logits(texts) returns the raw logit for each text (sigmoid(logit) = raw P(AI) of the model).
"""
import logging
import os
import threading
import time

from . import config, open_pangram, textclean

log = logging.getLogger("litmus.model")

_lock = threading.Lock()        # one inference (or load) at a time
_clock = threading.local()      # compute seconds of the current thread (model calls only, no wait for the lock)


def compute_seconds():
    """Seconds this thread spent inside model calls since the thread started. Take a difference around a scan."""
    return getattr(_clock, "seconds", 0.0)


def _add_compute(t0):
    _clock.seconds = getattr(_clock, "seconds", 0.0) + (time.time() - t0)
_state = {"tok": None, "model": None, "device": None, "load_seconds": None, "error": None, "loaded_at": None}


def _pick_device(torch):
    if config.DEVICE != "auto":
        return config.DEVICE
    try:
        if torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


class _OnnxTokenizer:
    """The part of the Hugging Face tokenizer that the engine uses, on the `tokenizers` package alone."""

    def __init__(self, path):
        from tokenizers import Tokenizer

        self.tok = Tokenizer.from_file(str(path))
        self.tok.no_padding()      # tokenizer.json can carry a fixed padding or truncation setting
        self.tok.no_truncation()
        self.cls, self.sep, self.pad = (self.tok.token_to_id(t) for t in ("[CLS]", "[SEP]", "[PAD]"))
        if None in (self.cls, self.sep, self.pad):
            raise RuntimeError("tokenizer.json has no [CLS], [SEP] or [PAD] token")

    def content_ids(self, texts):
        return [e.ids for e in self.tok.encode_batch(list(texts), add_special_tokens=False)]


def _load_onnx_locked():
    import onnxruntime as ort

    t0 = time.time()
    tok = _OnnxTokenizer(config.ONNX_TOKENIZER)
    so = ort.SessionOptions()
    threads = int(os.environ.get("LITMUS_ONNX_THREADS", "0"))
    if threads > 0:
        so.intra_op_num_threads = threads
    # A serverless CPU is shared: worker threads that spin while they wait burn the CPU share.
    if os.environ.get("LITMUS_ONNX_SPIN", "0") != "1":
        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
    _state["threads"] = threads or None
    sess = ort.InferenceSession(str(config.ONNX_MODEL), so, providers=["CPUExecutionProvider"])
    _state.update(tok=tok, model=sess, device="cpu (onnx, 8-bit)", load_seconds=round(time.time() - t0, 2),
                  error=None, loaded_at=time.time())
    log.info("onnx model loaded in %.1f s", time.time() - t0)


def _score_onnx(texts, max_len):
    """One text per model call. With 8-bit dynamic quantization the value ranges are measured per call,
    so a padded batch would change each score a little. Single calls give the same score every time."""
    import numpy as np

    tok, sess = _state["tok"], _state["model"]
    out = []
    for ids in tok.content_ids(texts):
        row = [tok.cls] + ids[: max_len - 2] + [tok.sep]
        inp = np.asarray([row], dtype=np.int64)
        logits = sess.run(["logits"], {"input_ids": inp, "attention_mask": np.ones_like(inp)})[0]
        out.append(float(logits.reshape(-1)[0]))
    return out


def _load_locked():
    if _state["model"] is not None:
        return
    if config.BACKEND == "onnx":
        return _load_onnx_locked()
    import torch
    from transformers import AutoTokenizer, AutoModelForSequenceClassification

    t0 = time.time()
    tok = AutoTokenizer.from_pretrained(config.MODEL_REPO, cache_dir=str(config.MODEL_CACHE))
    model = AutoModelForSequenceClassification.from_pretrained(config.MODEL_REPO, cache_dir=str(config.MODEL_CACHE))
    model.eval()
    dev = _pick_device(torch)
    try:
        model = model.to(dev)
        with torch.inference_mode():  # smoke test on the device; fall back to the CPU when it fails
            enc = tok(["A short warm-up sentence for the detector."], return_tensors="pt").to(dev)
            model(input_ids=enc["input_ids"], attention_mask=enc["attention_mask"])
    except Exception as e:  # pragma: no cover - depends on the machine
        log.warning("device %s failed (%s); using cpu", dev, e)
        dev = "cpu"
        model = model.to("cpu")
    _state.update(tok=tok, model=model, device=dev, load_seconds=round(time.time() - t0, 2), error=None,
                  loaded_at=time.time())
    log.info("model loaded on %s in %.1f s", dev, time.time() - t0)


_second = {"tok": None, "model": None, "head": None, "error": None}


def _load_second_locked():
    """tropa-mini: DeBERTa-v3-large, mean pooling over the tokens and a 4-class head (human, ai, ai_edited, humanized).
    When it cannot load, the engine goes on with Vanguard alone and /v1/health shows the error."""
    if not config.SECOND_ENABLED or _second["model"] is not None or _second["error"]:
        return
    try:
        import torch
        from huggingface_hub import hf_hub_download
        from safetensors.torch import load_file
        from transformers import AutoConfig, AutoModel, AutoTokenizer

        repo, cache = config.SECOND_REPO, str(config.MODEL_CACHE)
        cfg = AutoConfig.from_pretrained(repo, cache_dir=cache)
        tok = AutoTokenizer.from_pretrained(repo, cache_dir=cache)
        path = os.path.join(repo, "model.safetensors")  # a local folder, or a Hugging Face repo
        sd = load_file(path if os.path.isfile(path) else hf_hub_download(repo, "model.safetensors", cache_dir=cache))
        with torch.device("meta"):  # take the weights from the file instead of copying them: half the memory
            m = AutoModel.from_config(cfg)
        m.load_state_dict({k[len("model."):]: v for k, v in sd.items() if k.startswith("model.")}, assign=True)
        m.embeddings.position_ids = torch.arange(cfg.max_position_embeddings).expand((1, -1))  # not in the file
        head = torch.nn.Linear(cfg.hidden_size, cfg.detector_num_labels)
        head.load_state_dict({"weight": sd["classifier.weight"], "bias": sd["classifier.bias"]})
        dev = _state["device"]
        _second.update(tok=tok, model=m.float().eval().to(dev), head=head.float().eval().to(dev))
        log.info("second detector loaded on %s", dev)
    except Exception as e:
        _second["error"] = f"{type(e).__name__}: {e}"
        log.exception("second detector not loaded; using Vanguard alone")


def score_second(texts, batch=16):
    """Margin of the second detector for each text: log P(not human) - log P(human). None when it is off."""
    texts = [textclean.normalize(t) for t in texts]
    ensure_loaded()
    if _second["model"] is None:
        return None
    if not texts:
        return []
    import torch

    tok, m, head, dev = _second["tok"], _second["model"], _second["head"], _state["device"]
    order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
    out = [0.0] * len(texts)
    with _lock, torch.inference_mode():
        t0 = time.time()
        for a in range(0, len(order), batch):
            idx = order[a:a + batch]
            enc = tok([texts[i] for i in idx], truncation=True, max_length=config.SECOND_MAX_TOKENS, padding=True,
                      return_tensors="pt").to(dev)
            h = m(input_ids=enc["input_ids"], attention_mask=enc["attention_mask"])[0]
            k = enc["attention_mask"].unsqueeze(-1).float()
            lg = head((h * k).sum(1) / k.sum(1)).float()
            for i, v in zip(idx, (torch.logsumexp(lg[:, 1:], 1) - lg[:, 0]).cpu().tolist()):
                out[i] = float(v)
        _add_compute(t0)
    return out


def score_open_pangram(texts):
    """Score 0-1 of Pangram's open model for each text. None when it is off or did not load."""
    if not config.OPEN_PANGRAM_ENABLED:
        return None
    ensure_loaded()
    if not open_pangram.loaded():
        return None
    if not texts:
        return []
    with _lock:
        t0 = time.time()
        out = open_pangram.score_locked([textclean.normalize(t) for t in texts])
        _add_compute(t0)
    return out


def ensure_loaded():
    with _lock:
        try:
            _load_locked()
            _load_second_locked()
            open_pangram.load_locked(_state["device"])
        except Exception as e:
            _state["error"] = f"{type(e).__name__}: {e}"
            raise


def tokenizer():
    ensure_loaded()
    return _state["tok"]


def status():
    return {
        "loaded": _state["model"] is not None,
        "device": _state["device"],
        "repo": config.MODEL_REPO,
        "backend": config.BACKEND,
        "cpus": os.cpu_count(),
        "cpus_usable": len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
        "threads": _state.get("threads"),
        "load_seconds": _state["load_seconds"],
        "error": _state["error"],
        "second": {"repo": config.SECOND_REPO, "enabled": config.SECOND_ENABLED, "loaded": _second["model"] is not None,
                   "error": _second["error"]},
        "open_pangram": open_pangram.status(),
    }


def count_tokens(texts):
    """Number of content tokens (no special tokens) for each text."""
    tok = tokenizer()
    if config.BACKEND == "onnx":
        return [len(x) for x in tok.content_ids(texts)]
    enc = tok(list(texts), add_special_tokens=False)["input_ids"]
    return [len(x) for x in enc]


def score_logits(texts, batch_tokens=8192, max_len=config.MAX_MODEL_TOKENS):
    """Raw logits for each text. Texts longer than max_len tokens are cut (callers make windows first).
    Every caller gets the same clean-up (textclean.normalize): curly and straight quotes give the same score."""
    texts = [textclean.normalize(t) for t in texts]
    if not texts:
        return []
    ensure_loaded()
    if config.BACKEND == "onnx":
        with _lock:
            t0 = time.time()
            try:
                return _score_onnx(texts, max_len)
            finally:
                _add_compute(t0)
    import torch

    tok, model, dev = _state["tok"], _state["model"], _state["device"]
    lens = count_tokens(texts)
    order = sorted(range(len(texts)), key=lambda i: lens[i])
    out = [0.0] * len(texts)
    with _lock, torch.inference_mode():
        t_compute = time.time()
        i = 0
        while i < len(order):
            # batches with about batch_tokens padded tokens
            longest = min(lens[order[i]] + 2, max_len)
            j = i + 1
            while j < len(order):
                longest = min(max(longest, lens[order[j]] + 2), max_len)
                if longest * (j - i + 1) > batch_tokens or j - i >= 64:
                    break
                j += 1
            idx = order[i:j]
            enc = tok([texts[k] for k in idx], truncation=True, max_length=max_len, padding=True, return_tensors="pt")
            enc = {k: v.to(dev) for k, v in enc.items() if k in ("input_ids", "attention_mask")}
            logits = model(**enc).logits.float()[:, 0].cpu().tolist()
            for k, v in zip(idx, logits):
                out[k] = float(v)
            i = j
        _add_compute(t_compute)
    return out
