"""Inkcheck engine on Modal: the FastAPI app of main.py on a GPU, scaled to zero when idle.

Deploy (from the repo root):
    modal secret create inkcheck-engine LITMUS_ENGINE_SECRET=<32+ random characters>
    modal deploy engine/modal_app.py

The URL Modal prints (https://<workspace>--inkcheck-engine-web.modal.run) is the web app's LITMUS_ENGINE_URL,
and the same secret is its LITMUS_ENGINE_SECRET. The engine refuses every request without that secret.

Language model: LITMUS_LLM_BACKEND=opencode. The engine holds no LLM key. The web app sends the signed-in person's
OpenCode Go key and model in x-llm-* headers with each request (see llm_provider.py).
"""
import os
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
MODEL_REPO = "ShantanuT01/vanguard-ai-text-detector"
SECOND_REPO = "wasitaigeneratedcom/tropa-mini-ai-text-detector"  # same as config.SECOND_REPO
# Pangram's open model as judge: non-commercial license. `INKCHECK_OPEN_PANGRAM=1 modal deploy engine/modal_app.py`
# needs a Modal secret "huggingface" with HF_TOKEN, from an account that accepted the terms of both repos below.
OPEN_PANGRAM = os.environ.get("INKCHECK_OPEN_PANGRAM", "0") == "1"
OPEN_PANGRAM_REPOS = ("meta-llama/Llama-3.2-3B", "pangram/editlens_Llama-3.2-3B")  # same as config.py
# "Natural rewrite" (features/humanizer/natural.py): `INKCHECK_NATURAL=1` also deploys the rewriter model below, in its
# own GPU container. 24 GB of weights in full precision, so it needs more than an L4.
NATURAL = os.environ.get("INKCHECK_NATURAL", "0") == "1"
NATURAL_REPO, NATURAL_REV = "abacusai/Smaug-Humanizer", "02666472dbbe7bf1d9ed0abbf684f640e0346f06"  # Apache-2.0
GPU = os.environ.get("INKCHECK_GPU", "L4")  # L4: the GPU the detector was benchmarked on (about 0.5 s per scan)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch==2.15.0", "transformers==5.27.1", "safetensors==0.8.0", "huggingface_hub==2.7.0",
        "tokenizers==0.23.3", "numpy==2.5.5", "scikit-learn==1.10.0", "fastapi==0.168.0", "starlette==1.10.0",
        "pydantic==2.14.4", "python-multipart==0.0.34", "pypdf==7.3.1", "python-docx==1.2.0", "httpx==0.29.0",
        "websockets>=15", "ddgs==9.16.1", "trafilatura==2.4.0", "rapidfuzz==3.14.7", "textstat==0.7.13",
        *(("peft==0.22.0", "bitsandbytes==0.51.0", "accelerate==1.16.0", "emoji==2.16.0") if OPEN_PANGRAM else ()),
    )
    # Bake the detector weights into the image, so a new container starts without a download.
    .env({"LITMUS_MODEL_CACHE": "/models"})
    .run_commands(
        "python -c \"from transformers import AutoTokenizer, AutoModelForSequenceClassification as M; "
        f"r='{MODEL_REPO}'; AutoTokenizer.from_pretrained(r, cache_dir='/models'); "
        "M.from_pretrained(r, cache_dir='/models')\"",
        # the second detector: configuration, tokenizer and weights
        "python -c \"from huggingface_hub import snapshot_download as d; "
        f"d('{SECOND_REPO}', cache_dir='/models', allow_patterns=['*.json', '*.safetensors', 'NOTICE'])\""
    )
)
if OPEN_PANGRAM:
    image = image.run_commands(
        "python -c \"from huggingface_hub import snapshot_download as d; "
        f"[d(r, cache_dir='/models', allow_patterns=['*.json', '*.safetensors']) for r in {OPEN_PANGRAM_REPOS}]\"",
        secrets=[modal.Secret.from_name("huggingface")],
    )
image = (
    image.env({
        "PYTHONUNBUFFERED": "1",
        "LITMUS_OPEN_PANGRAM": "1" if OPEN_PANGRAM else "0",
        "INKCHECK_OPEN_PANGRAM": "1" if OPEN_PANGRAM else "0",
        "INKCHECK_NATURAL": "1" if NATURAL else "0",
        "HF_HUB_OFFLINE": "1",
        "LITMUS_HOSTED": "1",
        "LITMUS_BACKEND": "torch",
        "LITMUS_DEVICE": "cuda",
        "LITMUS_LLM_BACKEND": "opencode",
        "LITMUS_DATA_DIR": "/tmp/inkcheck",
    })
    .add_local_dir(
        HERE, "/app",
        ignore=["models", "tests", "logs", "**/__pycache__", "**/*.pyc", ".venv", ".vercel", "*.md", "Dockerfile*"],
    )
)

app = modal.App("inkcheck-engine", image=image)

if NATURAL:
    rewriter_image = (
        modal.Image.debian_slim(python_version="3.12")
        .pip_install("torch==2.15.0", "torchvision", "transformers==5.27.1", "accelerate==1.16.0", "huggingface_hub==2.7.0", "pillow", "librosa")
        .run_commands(
            "python -c \"from huggingface_hub import snapshot_download as d; "
            f"d('{NATURAL_REPO}', revision='{NATURAL_REV}', local_dir='/rewriter', allow_patterns=['*.json', '*.jinja', '*.safetensors'])\""
        )
        .env({"HF_HUB_OFFLINE": "1", "INKCHECK_NATURAL": "1"})
    )

    @app.cls(image=rewriter_image, gpu=["L40S", "A100-40GB"], timeout=300, scaledown_window=60, min_containers=0, max_containers=1)
    class Rewriter:
        @modal.enter()
        def load(self):
            import torch
            from transformers import AutoModelForImageTextToText, AutoTokenizer

            self.tok = AutoTokenizer.from_pretrained("/rewriter")
            self.tok.padding_side = "left"
            self.model = AutoModelForImageTextToText.from_pretrained("/rewriter", dtype=torch.bfloat16, device_map="cuda", use_kernels=False)  # no kernel download: offline

        @modal.method()
        def write(self, prompts: list[str], n: int) -> list[list[tuple[str, bool]]]:
            end, out = "<end_of_turn>", []
            for k in range(0, len(prompts), 4):  # 4 passages x 8 rewrites at a time
                chats = [self.tok.apply_chat_template([{"role": "user", "content": p}], add_generation_prompt=True, tokenize=False) for p in prompts[k:k + 4]]
                enc = self.tok(chats, return_tensors="pt", padding=True, add_special_tokens=False).to("cuda")
                got = self.model.generate(**enc, max_new_tokens=1000, do_sample=True, temperature=1.0, top_p=0.95, top_k=64,
                                          num_return_sequences=n, tokenizer=self.tok, stop_strings=[end])
                raw = [self.tok.decode(x[enc["input_ids"].shape[1]:], skip_special_tokens=False) for x in got]
                done = [(r.split(end)[0].strip(), end in r) for r in raw]  # no end mark: cut off at the token limit
                out += [done[i:i + n] for i in range(0, len(done), n)]
            return out


@app.function(
    gpu=GPU,
    secrets=[modal.Secret.from_name("inkcheck-engine")],
    timeout=900,            # a humanizer step can run for minutes
    scaledown_window=300,   # keep a warm container 5 minutes after the last request, then scale to zero
    min_containers=0,
)
@modal.concurrent(max_inputs=8)  # the detector runs one inference at a time (a lock in model.py); LLM calls overlap
@modal.asgi_app()
def web():
    import sys

    sys.path.insert(0, "/app")
    os.chdir("/app")
    from litmus_engine import model
    import main

    model.ensure_loaded()  # load the weights before the first request is served
    if NATURAL:
        import natural  # on the path since main loaded the humanizer feature

        natural.set_writer(lambda parts, n: Rewriter().write.remote([natural.PROMPT.format(text=p) for p in parts], n))
    return main.app
