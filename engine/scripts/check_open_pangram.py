"""Does our copy of Pangram's open model give the scores that Pangram published? Runs on the Modal GPU, about a minute
after the image is built. Needs the "huggingface" secret (see modal_app.py) and a clone of pangramlabs/EditLens.

    INKCHECK_OPEN_PANGRAM=1 PYTHONPATH=engine modal run engine/scripts/check_open_pangram.py --data EditLens/data
"""
import csv
import random
import sys

sys.path.insert(0, "/app")  # in the container the engine is there
import modal_app  # noqa: E402

app = modal_app.modal.App("inkcheck-open-pangram-check", image=modal_app.image)
COL = "editlens_Llama-3.2-3B_score"


@app.function(gpu=modal_app.GPU, timeout=600)
def score(texts):
    import time

    sys.path.insert(0, "/app")
    from litmus_engine import model, open_pangram

    model.ensure_loaded()
    if not open_pangram.loaded():
        raise RuntimeError(open_pangram.status()["error"])
    t0 = time.time()
    with model._lock:  # straight to the model: no textclean, like the published run
        out = open_pangram.score_locked(texts)
    return out, time.time() - t0


@app.local_entrypoint()
def main(data: str, n: int = 60):
    csv.field_size_limit(10**9)
    rows = []
    for name in ("human_detectors", "test"):
        with open(f"{data}/{name}.csv", encoding="utf8", newline="") as f:
            rows += random.Random(1).sample(list(csv.DictReader(f)), n // 2)
    got, secs = score.remote([r["text"] for r in rows])
    diff = sorted(abs(float(r[COL]) - g) for r, g in zip(rows, got))
    print(f"{len(rows)} texts in {secs:.1f} s; difference from the published score: median {diff[len(diff) // 2]:.4f}, "
          f"95% {diff[int(len(diff) * .95)]:.4f}, max {diff[-1]:.4f}")
    if diff[len(diff) // 2] > 0.02 or diff[int(len(diff) * .95)] > 0.15:
        sys.exit("The scores do not match: do not use this judge before the cause is found.")
