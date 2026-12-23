"""Humanizer feature router, mounted at /v1/humanizer.

    GET  /info       feature status
    POST /humanize   {text} -> {text, changed, before: {ai_probability}, after: {ai_probability}, tries, model, seconds}
    POST /round      {original, text, round} -> one review round: humanize `text`, Claude repairs it against
                     `original` (meaning and flow), full scan. {text, round, done, scan, after_humanize, editor, ...}.
                     The web app repeats rounds until done (class human) or MAX_ROUNDS.
    POST /natural    {text} -> {versions: [{text, checked, issues, points_total, points_kept}], checked, seconds}
                     (natural.py; only when the rewriter model is deployed, see "natural" in /info)

The rewrite uses the LLM of llm_provider (local Ollama, or publik API with the person's key when hosted).
The detector picks the rewrite. `before` and `after` are quick scores (one model pass); scan the new text with
POST /v1/detect for the full result.
"""
from __future__ import annotations

import sys
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict
from starlette.concurrency import run_in_threadpool

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from litmus_engine import config  # noqa: E402
from litmus_engine.detect import validate  # noqa: E402

import hz_core  # noqa: E402
import natural  # noqa: E402

router = APIRouter(tags=["humanizer"])
MAX_WORDS = 3000


MAX_KEEP = 60


def keep_phrases(keep: list[str] | None, original: str) -> list[str]:
    """The formatted phrases of a request: short, on one line, and really in the original text."""
    out = [" ".join(p.split()) for p in (keep or [])[:MAX_KEEP]]
    return list(dict.fromkeys(p for p in out if 0 < len(p) <= 120 and '"' not in p and p in original))


class HumanizeRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")
    text: str
    # natural: phrases with formatting (bold, a link, ...). A version that keeps them comes first.
    keep: list[str] | None = None


@router.get("/info")
def info():
    return {"ok": True, "natural": natural.available(), "natural_max_words": natural.MAX_WORDS, "styles": hz_core.ORDER, "max_rounds": hz_core.MAX_ROUNDS, "editor": hz_core.EDITOR_MODEL, "max_words": MAX_WORDS, "min_chars": config.MIN_CHARS, "min_words": config.MIN_WORDS}


@router.post("/humanize")
async def humanize(req: HumanizeRequest):
    from litmus_engine.detect import DetectError

    validate(req.text)
    if hz_core.words(req.text) > MAX_WORDS:
        raise DetectError("text_too_long", f"The humanizer takes at most {MAX_WORDS} words in one request.", 413, {"max_words": MAX_WORDS})
    return await run_in_threadpool(hz_core.humanize, req.text)


@router.post("/natural")
async def natural_rewrite(req: HumanizeRequest):
    from litmus_engine.detect import DetectError

    if not natural.available():
        raise DetectError("feature_off", "Natural rewrite is not turned on for this engine.", 503)
    validate(req.text)
    if hz_core.words(req.text) > natural.MAX_WORDS:
        raise DetectError("text_too_long", f"Natural rewrite takes at most {natural.MAX_WORDS} words in one request.", 413, {"max_words": natural.MAX_WORDS})
    r = await run_in_threadpool(natural.rewrite, req.text, keep_phrases(req.keep, req.text))
    if not r["versions"]:
        raise DetectError("no_rewrite", "The model gave no usable rewrite of this text. Try again.", 502)
    return r


class RoundRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")
    original: str
    text: str
    round: int = 1


@router.post("/round")
async def review_round(req: RoundRequest):
    from litmus_engine.detect import DetectError

    validate(req.text)
    for t in (req.original, req.text):
        if hz_core.words(t) > MAX_WORDS:
            raise DetectError("text_too_long", f"The humanizer takes at most {MAX_WORDS} words in one request.", 413, {"max_words": MAX_WORDS})
    if not 1 <= req.round <= hz_core.MAX_ROUNDS:
        raise DetectError("invalid_request", f"round must be 1 to {hz_core.MAX_ROUNDS}.", 400)
    return await run_in_threadpool(hz_core.review_round, req.original, req.text, req.round)


class ScoreRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")
    texts: list[str]


@router.post("/score")
async def score(req: ScoreRequest):
    """Quick scores for the parallel search (the engine calls itself here to score on several copies at once)."""
    from litmus_engine.detect import DetectError

    if not 1 <= len(req.texts) <= 16 or any(hz_core.words(t) > MAX_WORDS for t in req.texts):
        raise DetectError("invalid_request", f"texts: 1 to 16 texts of at most {MAX_WORDS} words.", 400)
    return {"scores": await run_in_threadpool(lambda: [hz_core.quick_score(t) for t in req.texts])}


class StepRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")
    original: str
    text: str
    step: str
    round: int = 1
    # review: the checklist of the original from an earlier review of this run (the same points every round)
    points: list[dict] | None = None
    # phrases of the original with formatting (bold, a link, ...): rewrites keep them word for word
    keep: list[str] | None = None


@router.post("/step")
async def step(req: StepRequest):
    """One step of the live humanizer (docs/humanizer-steps.md): styles, sweep, review (Claude) or scan."""
    from litmus_engine.detect import DetectError

    validate(req.text)
    if req.step not in hz_core.STEPS:
        raise DetectError("invalid_request", f"step must be one of {', '.join(hz_core.STEPS)}.", 400)
    for t in (req.original, req.text):
        if hz_core.words(t) > MAX_WORDS:
            raise DetectError("text_too_long", f"The humanizer takes at most {MAX_WORDS} words in one request.", 413, {"max_words": MAX_WORDS})
    if not 1 <= req.round <= hz_core.MAX_ROUNDS:
        raise DetectError("invalid_request", f"round must be 1 to {hz_core.MAX_ROUNDS}.", 400)
    pts = [{"point": str(p.get("point", ""))[:400], "quote": str(p.get("quote", ""))[:400]} for p in (req.points or [])[:40] if isinstance(p, dict)]
    pts = [p for p in pts if p["point"] and hz_core._found(p["quote"], req.original)] or None  # only points of this original
    return await run_in_threadpool(hz_core.run_step, req.original, req.text, req.step, req.round, pts, keep_phrases(req.keep, req.original))
