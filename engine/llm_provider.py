"""Small provider interface for LLM calls: a local Ollama server, or publik API for the hosted version.

Every LLM feature in GPTHero calls `chat()` from this module. Two backends:

    ollama  (default on a computer) a local Ollama server. No text leaves the computer and no key is needed.
    publik  (default when hosted)   publik API (OpenAI-compatible /chat/completions). Each call is paid
                                    with the publik key of the person who sent the request: the web app
                                    sends it in the `x-publik-key` header, a middleware in main.py puts it
                                    in a context variable (set_request_key), and this module reads it.

Environment:
    LITMUS_LLM_BACKEND  "ollama" or "publik"  (default: publik when the engine is hosted, else ollama)
    LITMUS_LLM_URL      Ollama base URL       (default http://127.0.0.1:11434)
    LITMUS_LLM_MODEL    Ollama default model  (default qwen2.5:7b; qwen2.5:3b is the fast choice)
    LITMUS_PUBLIK_API   publik API base URL   (default https://publikhq.com/api/v1)
    LITMUS_PUBLIK_MODEL publik tier name      (default publik-fast; the Ollama names map to it)

Usage (from a feature router in engine/features/<key>/router.py):

    from llm_provider import chat, LLMError

    r = chat([{"role": "user", "content": "Say hi"}])
    r.content            # "Hi!"

    schema = {"type": "object", "properties": {"score": {"type": "integer"}}, "required": ["score"]}
    r = chat(messages, json_schema=schema, model="qwen2.5:3b")
    r.data               # {"score": 7}  (parsed JSON; LLMError "llm_bad_json" when the reply is not JSON)

    for piece in chat(messages, stream=True):   # generator of text pieces
        ...

Errors: every failure raises LLMError (code, message, status, details). LLMError is a subclass
of the engine's DetectError, so if a router lets it escape, the engine returns the normal error
JSON {"error": {"code", "message", "details"}} with the right HTTP status:
    llm_unavailable     503  the LLM server does not answer (or publik is busy: 429, 5xx)
    llm_model_missing   503  the Ollama model is not pulled (ollama pull <model>)
    llm_timeout         504  no answer before `timeout` seconds
    llm_bad_json        502  json_schema was given but the reply is not valid JSON (or does not match it)
    llm_error           502  any other error from the LLM server
    sign_in_required    401  publik backend: the request has no publik key, or publik refused the key
    insufficient_credit 402  publik backend: the person's publik balance is too low
                             (details: top_up_url, plan_embed_url, embed_url)

A publik key is a secret: this module never puts it in an error message, a detail or a log line.
Only the Python standard library is used (urllib), so the module adds no dependency.
"""

from __future__ import annotations

import contextvars
import json
import os
import socket
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Iterator

try:  # inside the engine: reuse its error type so the global handler formats the response
    from litmus_engine.detect import DetectError as _BaseError
except Exception:  # pragma: no cover - module used outside the engine
    class _BaseError(Exception):  # type: ignore[no-redef]
        def __init__(self, code, message, status=422, details=None):
            super().__init__(message)
            self.code, self.message, self.status, self.details = code, message, status, details or {}


DEFAULT_URL = "http://127.0.0.1:11434"
DEFAULT_MODEL = "qwen2.5:7b"
FAST_MODEL = "qwen2.5:3b"
DEFAULT_PUBLIK_API = "https://publikhq.com/api/v1"
DEFAULT_PUBLIK_MODEL = "publik-fast"
PUBLIK_TIERS = ("publik-fast", "publik-balanced", "publik-smart")

# The publik key of the request that is running now (set by the middleware in main.py).
_REQUEST_KEY: contextvars.ContextVar[str | None] = contextvars.ContextVar("litmus_publik_key", default=None)

# Inkcheck: the OpenCode Go settings of the request that is running now (set by the middleware in main.py from the
# x-llm-* headers the web app sends): {"key", "model", "api", "base"}. The key is a secret: never log it.
_REQUEST_LLM: contextvars.ContextVar[dict | None] = contextvars.ContextVar("inkcheck_llm", default=None)

OPENCODE_BASES = {
    "chat-completions": "https://opencode.ai/inference/go/openai/v1",
    "messages": "https://opencode.ai/inference/go/anthropic/v1",
}
OPENCODE_MIN_TOKENS = 4096   # reasoning models spend output tokens on thinking: a small cap would cut the answer
OPENCODE_DEFAULT_TOKENS = 8192
# OpenCode Go asks each client to name itself and to send a stable session ID per conversation
# (https://opencode.ai/docs/console/go/#where-can-i-use-it). Requests without the session are refused.
OPENCODE_USER_AGENT = "inkcheck/1.0"


def set_request_llm(cfg: dict | None) -> contextvars.Token:
    """Set the OpenCode Go settings of the current request. Give the token to reset_request_llm() at the end."""
    if cfg:
        api = cfg.get("api") if cfg.get("api") in OPENCODE_BASES else "chat-completions"
        base = (cfg.get("base") or "").strip().rstrip("/")
        if not base.startswith("https://opencode.ai/"):
            base = OPENCODE_BASES[api]  # only OpenCode's own endpoints: the key never goes anywhere else
        key, model = (cfg.get("key") or "").strip(), (cfg.get("model") or "").strip()
        session = (cfg.get("session") or "").strip()[:100] or str(uuid.uuid4())
        cfg = {"key": key, "model": model, "api": api, "base": base, "session": session} if key and model else None
    return _REQUEST_LLM.set(cfg)


def reset_request_llm(token: contextvars.Token) -> None:
    _REQUEST_LLM.reset(token)


def request_llm() -> dict | None:
    """The OpenCode Go settings of the current request, or None. Holds a secret: never log it or return it."""
    return _REQUEST_LLM.get()


def set_request_key(key: str | None) -> contextvars.Token:
    """Set the publik key of the current request. Give the token to reset_request_key() at the end."""
    key = (key or "").strip() or None
    return _REQUEST_KEY.set(key)


def reset_request_key(token: contextvars.Token) -> None:
    _REQUEST_KEY.reset(token)


def request_key() -> str | None:
    """The publik key of the current request, or None. A secret: never log it or return it."""
    return _REQUEST_KEY.get()


def _hosted() -> bool:
    try:
        from litmus_engine import config
        return bool(config.HOSTED)
    except Exception:  # pragma: no cover - module used outside the engine
        return os.environ.get("LITMUS_HOSTED", "") == "1" or bool(os.environ.get("VERCEL"))


def backend() -> str:
    """"opencode", "publik" or "ollama" (read at each call, so a test can change it)."""
    b = os.environ.get("LITMUS_LLM_BACKEND", "").strip().lower()
    if b in ("opencode", "publik", "ollama"):
        return b
    return "publik" if _hosted() else "ollama"


def base_url() -> str:
    if backend() == "opencode":
        cfg = request_llm()
        return cfg["base"] if cfg else OPENCODE_BASES["chat-completions"]
    if backend() == "publik":
        return publik_base()
    return os.environ.get("LITMUS_LLM_URL", DEFAULT_URL).rstrip("/")


def publik_base() -> str:
    return (os.environ.get("LITMUS_PUBLIK_API", "").strip() or DEFAULT_PUBLIK_API).rstrip("/")


def publik_model(model: str | None = None) -> str:
    """The publik tier for a model name: a tier name stays, any other name (an Ollama name) maps to LITMUS_PUBLIK_MODEL."""
    if model in PUBLIK_TIERS:
        return model  # type: ignore[return-value]
    if model and "/" in model:
        return model  # a pinned publik model, e.g. "anthropic/claude-sonnet-4-6"
    return os.environ.get("LITMUS_PUBLIK_MODEL", "").strip() or DEFAULT_PUBLIK_MODEL


def default_model() -> str:
    if backend() == "opencode":
        cfg = request_llm()
        return cfg["model"] if cfg else "not-configured"
    if backend() == "publik":
        return publik_model()
    return os.environ.get("LITMUS_LLM_MODEL", DEFAULT_MODEL)


def served_model(model: str | None = None) -> str:
    """The model name a result reports: the publik tier in the hosted version, else the local model that was asked for."""
    if backend() == "opencode":
        return default_model()  # Inkcheck: every call uses the model the person picked
    if backend() == "publik":
        return publik_model(model)
    return model or default_model()


class LLMError(_BaseError):
    """Raised for every LLM failure. Fields: code, message, status, details."""

    def __init__(self, code: str, message: str, status: int = 502, details: dict | None = None):
        super().__init__(code, message, status, details or {})

    def payload(self) -> dict:
        body: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details:
            body["details"] = self.details
        return {"error": body}


@dataclass
class ChatResult:
    content: str
    model: str
    data: Any = None  # parsed JSON when json_schema was given
    done_reason: str | None = None
    prompt_tokens: int | None = None
    output_tokens: int | None = None
    duration_ms: int | None = None
    raw: dict = field(default_factory=dict, repr=False)


def _unavailable(url: str, why: str) -> LLMError:
    return LLMError(
        "llm_unavailable",
        f"The local LLM server at {url} does not answer ({why}). "
        "Start Ollama (`ollama serve`) or set LITMUS_LLM_URL.",
        503,
        {"url": url},
    )


def _post(path: str, body: dict, timeout: float):
    url = os.environ.get("LITMUS_LLM_URL", DEFAULT_URL).rstrip("/")
    req = urllib.request.Request(
        url + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        try:
            msg = json.loads(text).get("error", text)
        except ValueError:
            msg = text
        model = body.get("model")
        if e.code == 404 and "not found" in str(msg).lower():
            raise LLMError(
                "llm_model_missing",
                f"The model '{model}' is not installed in Ollama. Run `ollama pull {model}`.",
                503,
                {"model": model},
            ) from None
        raise LLMError("llm_error", f"Ollama returned HTTP {e.code}: {msg}", 502, {"status": e.code}) from None
    except urllib.error.URLError as e:
        reason = e.reason
        if isinstance(reason, (socket.timeout, TimeoutError)):
            raise LLMError("llm_timeout", f"The local LLM did not answer within {timeout:.0f} s.", 504) from None
        raise _unavailable(url, str(reason)) from None
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The local LLM did not answer within {timeout:.0f} s.", 504) from None
    except (ConnectionError, OSError) as e:
        raise _unavailable(url, str(e)) from None


def _body(messages, model, json_schema, stream, options, keep_alive):
    if not isinstance(messages, list) or not messages:
        raise LLMError("invalid_request", "messages must be a non-empty list of {role, content}.", 400)
    # Memory guard (24 GB Mac): by default every call uses ONE model, so Ollama never holds two models at once.
    # Set LITMUS_LLM_SINGLE_MODEL=0 to let callers choose a model again.
    if os.environ.get("LITMUS_LLM_SINGLE_MODEL", "1") != "0":
        model = default_model()
    body: dict[str, Any] = {"model": model or default_model(), "messages": messages, "stream": stream}
    if json_schema is not None:
        body["format"] = json_schema  # Ollama structured output: a JSON schema or the string "json"
    opts = {"temperature": 0} if json_schema is not None else {}
    if options:
        opts.update(options)
    if opts:
        body["options"] = opts
    # Unload the model soon after the last call (default 2 minutes) to keep memory free.
    body["keep_alive"] = keep_alive if keep_alive is not None else os.environ.get("LITMUS_LLM_KEEP_ALIVE", "2m")
    return body


def chat(
    messages: list[dict],
    model: str | None = None,
    json_schema: dict | str | None = None,
    stream: bool = False,
    timeout: float = 120.0,
    options: dict | None = None,
    keep_alive: str | None = None,
):
    """Send a chat to the LLM (the local Ollama server, or publik API when the backend is publik).

    messages     [{"role": "system"|"user"|"assistant", "content": str}, ...]
    model        Ollama model name; default LITMUS_LLM_MODEL (qwen2.5:7b). The publik backend maps it to a tier.
    json_schema  JSON schema dict (or "json") for structured output; temperature defaults to 0
    stream       False -> ChatResult; True -> generator of text pieces (str)
    timeout      seconds to wait for the first byte (and between stream pieces)
    options      Ollama options, e.g. {"temperature": 0.2, "num_ctx": 8192, "num_predict": 512}
    keep_alive   how long Ollama keeps the model in memory, e.g. "10m" (Ollama only)
    """
    if backend() == "opencode":
        return _opencode_chat(messages, json_schema, stream, timeout, options)
    if backend() == "publik":
        return _publik_chat(messages, model, json_schema, stream, timeout, options)
    body = _body(messages, model, json_schema, stream, options, keep_alive)
    if stream:
        return _stream(body, timeout)
    t0 = time.monotonic()
    with _post("/api/chat", body, timeout) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
    content = (raw.get("message") or {}).get("content", "")
    result = ChatResult(
        content=content,
        model=raw.get("model", body["model"]),
        done_reason=raw.get("done_reason"),
        prompt_tokens=raw.get("prompt_eval_count"),
        output_tokens=raw.get("eval_count"),
        duration_ms=int((time.monotonic() - t0) * 1000),
        raw=raw,
    )
    if json_schema is not None:
        try:
            result.data = json.loads(content)
        except ValueError:
            raise LLMError("llm_bad_json", "The local LLM did not return valid JSON.", 502,
                           {"content": content[:500]}) from None
    return result


def _stream(body: dict, timeout: float) -> Iterator[str]:
    resp = _post("/api/chat", body, timeout)
    try:
        for line in resp:
            line = line.strip()
            if not line:
                continue
            try:
                part = json.loads(line)
            except ValueError:
                continue
            if part.get("error"):
                raise LLMError("llm_error", str(part["error"]), 502)
            piece = (part.get("message") or {}).get("content", "")
            if piece:
                yield piece
            if part.get("done"):
                break
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The local LLM stopped answering for {timeout:.0f} s.", 504) from None
    finally:
        resp.close()


# ---------------------------------------------------------------------------- publik backend

_SIGN_IN = "Sign in with publik to use this feature."


def _scrub(text: Any, key: str | None) -> str:
    """Text for an error message, with any copy of the key removed."""
    s = str(text or "")
    if key:
        s = s.replace(key, "[key]")
    return s[:500]


def _publik_body(messages, model, stream, options) -> dict:
    if not isinstance(messages, list) or not messages:
        raise LLMError("invalid_request", "messages must be a non-empty list of {role, content}.", 400)
    body: dict[str, Any] = {"model": publik_model(model), "messages": messages, "stream": bool(stream)}
    opts = options or {}
    # The Ollama options that have an OpenAI field; the others (num_ctx, keep_alive, ...) have no meaning here.
    if isinstance(opts.get("temperature"), (int, float)):
        body["temperature"] = opts["temperature"]
    if isinstance(opts.get("top_p"), (int, float)):
        body["top_p"] = opts["top_p"]
    if isinstance(opts.get("num_predict"), int) and opts["num_predict"] > 0:
        body["max_tokens"] = opts["num_predict"]
    return body


class _Refused(Exception):
    """publik answered 400 (for example, a response_format that it does not take)."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _publik_error(status: int, raw: bytes, key: str | None) -> Exception:
    try:
        err = (json.loads(raw.decode("utf-8", "replace")) or {}).get("error") or {}
        if not isinstance(err, dict):
            err = {"message": str(err)}
    except ValueError:
        err = {}
    msg = _scrub(err.get("message"), key)
    if status == 402:
        details = {k: err.get(k) for k in ("top_up_url", "plan_embed_url", "embed_url") if isinstance(err.get(k), str)}
        return LLMError("insufficient_credit", msg or "Not enough publik balance for this feature.", 402, details)
    if status in (401, 403):
        return LLMError("sign_in_required", _SIGN_IN, 401)
    if status in (408, 429):
        return LLMError("llm_unavailable", "The language model service is busy. Try again in a minute.", 503,
                        {"status": status})
    if status >= 500:
        return LLMError("llm_unavailable", "The language model service did not answer. Try again later.", 503,
                        {"status": status})
    if status == 400:
        return _Refused(msg or "The request was refused.")
    return LLMError("llm_error", f"The language model service answered with HTTP {status}. {msg}".strip(), 502,
                    {"status": status})


def _publik_open(body: dict, key: str, timeout: float):
    req = urllib.request.Request(
        publik_base() + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if body.get("stream") else "application/json",
            "Authorization": "Bearer " + key,
        },
        method="POST",
    )
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raw = e.read()
        e.close()
        raise _publik_error(e.code, raw, key) from None
    except urllib.error.URLError as e:
        if isinstance(e.reason, (socket.timeout, TimeoutError)):
            raise LLMError("llm_timeout", f"The language model did not answer within {timeout:.0f} s.", 504) from None
        raise LLMError("llm_unavailable", "The language model service does not answer. Check the connection.", 503,
                       {"url": publik_base()}) from None
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The language model did not answer within {timeout:.0f} s.", 504) from None
    except (ConnectionError, OSError):
        raise LLMError("llm_unavailable", "The language model service does not answer. Check the connection.", 503,
                       {"url": publik_base()}) from None


def _json_instruction(schema: dict | str) -> str:
    text = "Answer with one JSON object and nothing else."
    if isinstance(schema, dict):
        text += " The object must match this JSON schema:\n" + json.dumps(schema)
    return text


def _with_system(messages: list[dict], extra: str) -> list[dict]:
    out = [dict(m) for m in messages]
    if out and out[0].get("role") == "system":
        out[0]["content"] = f"{out[0].get('content', '')}\n\n{extra}"
    else:
        out.insert(0, {"role": "system", "content": extra})
    return out


_TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}


def _schema_errors(value: Any, schema: Any, path: str = "$") -> list[str]:
    """A small JSON schema check (type, required, properties, items, enum). Enough for the feature schemas."""
    if not isinstance(schema, dict):
        return []
    errs: list[str] = []
    t = schema.get("type")
    types = t if isinstance(t, list) else [t] if t else []
    if types:
        def ok(v, name):
            if name == "integer":
                return isinstance(v, int) and not isinstance(v, bool)
            if name == "number":
                return isinstance(v, (int, float)) and not isinstance(v, bool)
            py = _TYPES.get(name)
            return py is None or isinstance(v, py)
        if not any(ok(value, n) for n in types):
            return [f"{path}: expected {'/'.join(types)}"]
    if "enum" in schema and value not in schema["enum"]:
        errs.append(f"{path}: not one of the allowed values")
    if isinstance(value, dict):
        for k in schema.get("required") or []:
            if k not in value:
                errs.append(f"{path}.{k}: missing")
        for k, sub in (schema.get("properties") or {}).items():
            if k in value:
                errs.extend(_schema_errors(value[k], sub, f"{path}.{k}"))
    if isinstance(value, list) and isinstance(schema.get("items"), dict):
        for i, item in enumerate(value[:200]):
            errs.extend(_schema_errors(item, schema["items"], f"{path}[{i}]"))
    return errs


def _response_format(json_schema: dict | str) -> dict:
    if isinstance(json_schema, dict):
        return {"type": "json_schema", "json_schema": {"name": "result", "schema": json_schema, "strict": True}}
    return {"type": "json_object"}


def _publik_chat(messages, model, json_schema, stream, timeout, options):
    key = request_key()  # read now, in the request's context: a generator may run later in another thread
    body = _publik_body(messages, model, stream, options)
    if json_schema is not None and "temperature" not in body:
        body["temperature"] = 0
    if stream:
        return _publik_stream(body, key, json_schema, timeout)
    if not key:
        raise LLMError("sign_in_required", _SIGN_IN, 401)
    t0 = time.monotonic()
    raw = None
    if json_schema is not None:
        try:
            raw = _publik_json(dict(body, response_format=_response_format(json_schema)), key, timeout)
        except _Refused:
            if not isinstance(json_schema, dict):
                raise LLMError("llm_error", "The language model service refused the JSON request.", 502) from None
            raw = None  # json_schema not taken: ask for a JSON object, with the schema in the system message
        if raw is None:
            fallback = dict(body, messages=_with_system(messages, _json_instruction(json_schema)),
                            response_format={"type": "json_object"})
            try:
                raw = _publik_json(fallback, key, timeout)
            except _Refused as e:
                raise LLMError("llm_error", f"The language model service refused the request: {e.message}", 502) from None
    else:
        try:
            raw = _publik_json(body, key, timeout)
        except _Refused as e:
            raise LLMError("llm_error", f"The language model service refused the request: {e.message}", 502) from None
    choice = (raw.get("choices") or [{}])[0] or {}
    content = ((choice.get("message") or {}).get("content")) or ""
    usage = raw.get("usage") or {}
    result = ChatResult(
        content=content,
        model=raw.get("model") or body["model"],
        done_reason=choice.get("finish_reason"),
        prompt_tokens=usage.get("prompt_tokens"),
        output_tokens=usage.get("completion_tokens"),
        duration_ms=int((time.monotonic() - t0) * 1000),
        raw=raw,
    )
    if json_schema is not None:
        try:
            result.data = json.loads(content)
        except ValueError:
            raise LLMError("llm_bad_json", "The language model did not return valid JSON.", 502,
                           {"content": content[:500]}) from None
        errs = _schema_errors(result.data, json_schema) if isinstance(json_schema, dict) else []
        if errs:
            raise LLMError("llm_bad_json", "The language model returned JSON that does not match the schema.", 502,
                           {"errors": errs[:10]})
    return result


def _publik_json(body: dict, key: str, timeout: float) -> dict:
    with _publik_open(body, key, timeout) as resp:
        text = resp.read().decode("utf-8", "replace")
    try:
        data = json.loads(text)
    except ValueError:
        raise LLMError("llm_error", "The language model service sent an answer that is not JSON.", 502) from None
    if not isinstance(data, dict):
        raise LLMError("llm_error", "The language model service sent an answer that is not a JSON object.", 502)
    return data


def _publik_stream(body: dict, key: str | None, json_schema, timeout: float) -> Iterator[str]:
    if not key:
        raise LLMError("sign_in_required", _SIGN_IN, 401)
    if json_schema is not None:
        body = dict(body, messages=_with_system(body["messages"], _json_instruction(json_schema)),
                    response_format={"type": "json_object"})
    try:
        resp = _publik_open(body, key, timeout)
    except _Refused as e:
        raise LLMError("llm_error", f"The language model service refused the request: {e.message}", 502) from None
    try:
        for raw_line in resp:
            line = raw_line.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue  # blank lines, comments (": ping") and event names
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                part = json.loads(data)
            except ValueError:
                continue
            if isinstance(part, dict) and part.get("error"):
                e = part["error"] if isinstance(part["error"], dict) else {"message": str(part["error"])}
                status = e.get("status") if isinstance(e.get("status"), int) else 0
                if e.get("type") == "insufficient_credit" or status == 402:
                    raise _publik_error(402, json.dumps({"error": e}).encode(), key)
                raise LLMError("llm_error", _scrub(e.get("message"), key) or "The language model stopped.", 502)
            for ch in (part.get("choices") or []) if isinstance(part, dict) else []:
                piece = ((ch or {}).get("delta") or {}).get("content") or ""
                if piece:
                    yield piece
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The language model stopped answering for {timeout:.0f} s.", 504) from None
    finally:
        resp.close()


# ---------------------------------------------------------------------------- opencode backend (Inkcheck)
#
# OpenCode Go serves each model on ONE wire protocol: OpenAI chat completions or Anthropic messages. The web app
# reads the protocol of the chosen model from https://opencode.ai/inference/go/v1/models and sends it as x-llm-api.

_NOT_CONFIGURED = "Add your OpenCode Go API key and pick a model in Settings → AI model."


def _opencode_error(status: int, raw: bytes, key: str | None, model: str) -> Exception:
    try:
        body = json.loads(raw.decode("utf-8", "replace")) or {}
        err = body.get("error") if isinstance(body, dict) else None
        if isinstance(err, str):
            err = {"message": err}
        if not isinstance(err, dict):
            err = {"message": body.get("message") if isinstance(body, dict) else ""}
    except ValueError:
        err = {"message": raw[:300].decode("utf-8", "replace")}
    msg = _scrub(err.get("message"), key)
    if status in (401, 403):
        return LLMError("llm_key_rejected", "OpenCode Go refused the API key. Check it in Settings → AI model.", 401)
    if status == 402:
        return LLMError("llm_quota", msg or "Your OpenCode Go plan has no usage left right now.", 402)
    if status == 404:
        return LLMError("llm_model_missing", f"OpenCode Go does not serve the model '{model}'. Pick another in Settings → AI model.",
                        400, {"model": model})
    if status == 429:
        return LLMError("llm_rate_limited",
                        "OpenCode Go says you hit a usage or rate limit. Wait a bit, or pick another model.", 429)
    if status in (408,) or status >= 500:
        return LLMError("llm_unavailable", "OpenCode Go did not answer. Try again in a minute.", 503, {"status": status})
    if status == 400:
        return _Refused(msg or "The request was refused.")
    return LLMError("llm_error", f"OpenCode Go answered with HTTP {status}. {msg}".strip(), 502, {"status": status})


def _opencode_open(url: str, body: dict, headers: dict, key: str, model: str, timeout: float):
    cfg = request_llm() or {}
    headers = {**headers, "User-Agent": OPENCODE_USER_AGENT,
               "x-opencode-session": headers.get("x-opencode-session") or cfg.get("session") or str(uuid.uuid4())}
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raw = e.read()
        e.close()
        raise _opencode_error(e.code, raw, key, model) from None
    except urllib.error.URLError as e:
        if isinstance(e.reason, (socket.timeout, TimeoutError)):
            raise LLMError("llm_timeout", f"The language model did not answer within {timeout:.0f} s.", 504) from None
        raise LLMError("llm_unavailable", "OpenCode Go does not answer. Check the connection.", 503) from None
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The language model did not answer within {timeout:.0f} s.", 504) from None
    except (ConnectionError, OSError):
        raise LLMError("llm_unavailable", "OpenCode Go does not answer. Check the connection.", 503) from None


def _loose_json(content: str) -> Any:
    """JSON from a model reply: plain, inside a ``` fence, after a <think> block, or the outermost {...}."""
    import re as _re
    text = _re.sub(r"<think>.*?</think>", "", content or "", flags=_re.S | _re.I).strip()
    try:
        return json.loads(text)
    except ValueError:
        pass
    m = _re.search(r"```(?:json)?\s*(.*?)```", text, _re.S | _re.I)
    if m:
        try:
            return json.loads(m.group(1).strip())
        except ValueError:
            pass
    for open_c, close_c in (("{", "}"), ("[", "]")):
        a, b = text.find(open_c), text.rfind(close_c)
        if a != -1 and b > a:
            try:
                return json.loads(text[a:b + 1])
            except ValueError:
                continue
    raise ValueError("no JSON")


def _max_tokens(options: dict | None) -> int:
    n = (options or {}).get("num_predict")
    return max(int(n), OPENCODE_MIN_TOKENS) if isinstance(n, int) and n > 0 else OPENCODE_DEFAULT_TOKENS


def _opencode_chat(messages, json_schema, stream, timeout, options):
    cfg = request_llm()  # read now, in the request's context: a generator may run later in another thread
    if not cfg:
        raise LLMError("llm_not_configured", _NOT_CONFIGURED, 400)
    if not isinstance(messages, list) or not messages:
        raise LLMError("invalid_request", "messages must be a non-empty list of {role, content}.", 400)
    if cfg["api"] == "messages":
        return _anthropic_chat(cfg, messages, json_schema, stream, timeout, options)
    return _oai_chat(cfg, messages, json_schema, stream, timeout, options)


def _finish(cfg, content, raw, t0, json_schema, usage_in, usage_out, done_reason=None) -> ChatResult:
    import re as _re
    content = _re.sub(r"<think>.*?</think>", "", content or "", flags=_re.S | _re.I).strip()
    result = ChatResult(content=content, model=cfg["model"], done_reason=done_reason, prompt_tokens=usage_in,
                        output_tokens=usage_out, duration_ms=int((time.monotonic() - t0) * 1000), raw=raw)
    if json_schema is not None:
        try:
            result.data = _loose_json(content)
        except ValueError:
            raise LLMError("llm_bad_json", "The language model did not return valid JSON.", 502,
                           {"content": content[:500]}) from None
        errs = _schema_errors(result.data, json_schema) if isinstance(json_schema, dict) else []
        if errs:
            raise LLMError("llm_bad_json", "The language model returned JSON that does not match the schema.", 502,
                           {"errors": errs[:10]})
    return result


# --- OpenAI chat completions

def _oai_headers(cfg: dict, stream: bool) -> dict:
    return {"Content-Type": "application/json", "Authorization": "Bearer " + cfg["key"], "x-opencode-session": cfg["session"],
            "Accept": "text/event-stream" if stream else "application/json"}


def _oai_body(cfg, messages, stream, options) -> dict:
    body: dict[str, Any] = {"model": cfg["model"], "messages": messages, "stream": bool(stream),
                            "max_tokens": _max_tokens(options)}
    opts = options or {}
    if isinstance(opts.get("temperature"), (int, float)):
        body["temperature"] = opts["temperature"]
    if isinstance(opts.get("top_p"), (int, float)):
        body["top_p"] = opts["top_p"]
    return body


def _oai_json(cfg, body, timeout) -> dict:
    url = cfg["base"] + "/chat/completions"
    with _opencode_open(url, body, _oai_headers(cfg, False), cfg["key"], cfg["model"], timeout) as resp:
        text = resp.read().decode("utf-8", "replace")
    try:
        data = json.loads(text)
    except ValueError:
        raise LLMError("llm_error", "OpenCode Go sent an answer that is not JSON.", 502) from None
    if not isinstance(data, dict):
        raise LLMError("llm_error", "OpenCode Go sent an answer that is not a JSON object.", 502)
    return data


def _oai_chat(cfg, messages, json_schema, stream, timeout, options):
    body = _oai_body(cfg, messages, stream, options)
    if json_schema is not None and "temperature" not in body:
        body["temperature"] = 0
    if stream:
        return _oai_stream(cfg, body, json_schema, timeout)
    t0 = time.monotonic()
    if json_schema is None:
        attempts = [body]
    else:
        instructed = _with_system(messages, _json_instruction(json_schema))
        attempts = [
            dict(body, response_format=_response_format(json_schema)),                # strict schema
            dict(body, messages=instructed, response_format={"type": "json_object"}),  # JSON mode
            dict(body, messages=instructed),                                           # instruction only
        ]
    raw, last = None, None
    for attempt in attempts:
        try:
            raw = _oai_json(cfg, attempt, timeout)
            break
        except _Refused as e:
            last = e
    if raw is None:
        raise LLMError("llm_error", f"OpenCode Go refused the request: {last.message if last else ''}".strip(), 502)
    choice = (raw.get("choices") or [{}])[0] or {}
    content = ((choice.get("message") or {}).get("content")) or ""
    usage = raw.get("usage") or {}
    return _finish(cfg, content, raw, t0, json_schema, usage.get("prompt_tokens"), usage.get("completion_tokens"),
                   choice.get("finish_reason"))


def _oai_stream(cfg, body, json_schema, timeout) -> Iterator[str]:
    if json_schema is not None:
        body = dict(body, messages=_with_system(body["messages"], _json_instruction(json_schema)))
    url = cfg["base"] + "/chat/completions"
    try:
        resp = _opencode_open(url, body, _oai_headers(cfg, True), cfg["key"], cfg["model"], timeout)
    except _Refused as e:
        raise LLMError("llm_error", f"OpenCode Go refused the request: {e.message}", 502) from None
    try:
        for raw_line in resp:
            line = raw_line.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                part = json.loads(data)
            except ValueError:
                continue
            if isinstance(part, dict) and part.get("error"):
                e = part["error"] if isinstance(part["error"], dict) else {"message": str(part["error"])}
                raise LLMError("llm_error", _scrub(e.get("message"), cfg["key"]) or "The language model stopped.", 502)
            for ch in (part.get("choices") or []) if isinstance(part, dict) else []:
                piece = ((ch or {}).get("delta") or {}).get("content") or ""
                if piece:
                    yield piece
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The language model stopped answering for {timeout:.0f} s.", 504) from None
    finally:
        resp.close()


# --- Anthropic messages

def _anthropic_headers(cfg: dict, stream: bool) -> dict:
    return {"Content-Type": "application/json", "x-api-key": cfg["key"], "Authorization": "Bearer " + cfg["key"], "x-opencode-session": cfg["session"],
            "anthropic-version": "2023-06-01", "Accept": "text/event-stream" if stream else "application/json"}


def _anthropic_body(cfg, messages, stream, options, extra_system: str | None = None) -> dict:
    system = [str(m.get("content") or "") for m in messages if m.get("role") == "system"]
    if extra_system:
        system.append(extra_system)
    turns: list[dict] = []
    for m in messages:
        role = m.get("role")
        if role == "system":
            continue
        role = "assistant" if role == "assistant" else "user"
        text = str(m.get("content") or "")
        if turns and turns[-1]["role"] == role:  # the messages API wants user and assistant turns to alternate
            turns[-1]["content"] += "\n\n" + text
        else:
            turns.append({"role": role, "content": text})
    if not turns or turns[0]["role"] != "user":
        turns.insert(0, {"role": "user", "content": "(start)"})
    body: dict[str, Any] = {"model": cfg["model"], "messages": turns, "max_tokens": _max_tokens(options),
                            "stream": bool(stream)}
    if system:
        body["system"] = "\n\n".join(s for s in system if s)
    opts = options or {}
    if isinstance(opts.get("temperature"), (int, float)):
        body["temperature"] = max(0.0, min(1.0, float(opts["temperature"])))
    return body


def _anthropic_chat(cfg, messages, json_schema, stream, timeout, options):
    extra = _json_instruction(json_schema) if json_schema is not None else None
    body = _anthropic_body(cfg, messages, stream, options, extra)
    if json_schema is not None and "temperature" not in body:
        body["temperature"] = 0
    url = cfg["base"] + "/messages"
    if stream:
        return _anthropic_stream(cfg, url, body, timeout)
    t0 = time.monotonic()
    try:
        with _opencode_open(url, body, _anthropic_headers(cfg, False), cfg["key"], cfg["model"], timeout) as resp:
            text = resp.read().decode("utf-8", "replace")
    except _Refused as e:
        raise LLMError("llm_error", f"OpenCode Go refused the request: {e.message}", 502) from None
    try:
        raw = json.loads(text)
    except ValueError:
        raise LLMError("llm_error", "OpenCode Go sent an answer that is not JSON.", 502) from None
    blocks = raw.get("content") if isinstance(raw, dict) else None
    content = "".join(b.get("text", "") for b in (blocks or []) if isinstance(b, dict) and b.get("type") == "text")
    usage = raw.get("usage") or {}
    return _finish(cfg, content, raw, t0, json_schema, usage.get("input_tokens"), usage.get("output_tokens"),
                   raw.get("stop_reason"))


def _anthropic_stream(cfg, url, body, timeout) -> Iterator[str]:
    try:
        resp = _opencode_open(url, body, _anthropic_headers(cfg, True), cfg["key"], cfg["model"], timeout)
    except _Refused as e:
        raise LLMError("llm_error", f"OpenCode Go refused the request: {e.message}", 502) from None
    try:
        for raw_line in resp:
            line = raw_line.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            try:
                part = json.loads(line[5:].strip())
            except ValueError:
                continue
            if not isinstance(part, dict):
                continue
            kind = part.get("type")
            if kind == "error":
                e = part.get("error") if isinstance(part.get("error"), dict) else {"message": str(part.get("error"))}
                raise LLMError("llm_error", _scrub(e.get("message"), cfg["key"]) or "The language model stopped.", 502)
            if kind == "content_block_delta":
                d = part.get("delta") or {}
                if d.get("type") == "text_delta" and d.get("text"):
                    yield d["text"]
            if kind == "message_stop":
                break
    except (socket.timeout, TimeoutError):
        raise LLMError("llm_timeout", f"The language model stopped answering for {timeout:.0f} s.", 504) from None
    finally:
        resp.close()


# ---------------------------------------------------------------------------- status


def models(timeout: float = 5.0) -> list[str]:
    """Names of the installed Ollama models (publik backend: the tier in use). Raises LLMError("llm_unavailable")."""
    if backend() == "opencode":
        return [default_model()]
    if backend() == "publik":
        return [publik_model()]
    url = base_url()
    try:
        with urllib.request.urlopen(url + "/api/tags", timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError) as e:
        raise _unavailable(url, str(getattr(e, "reason", e))) from None
    return [m.get("name", "") for m in data.get("models", [])]


def status(timeout: float = 3.0) -> dict:
    """{"ok", "backend", "url", "default_model", "models", "default_model_installed", "error"} - never raises.

    publik backend: no network call. ok = the base URL is set and the current request has a publik key."""
    if backend() == "opencode":
        cfg = request_llm()
        out_oc: dict[str, Any] = {"ok": bool(cfg), "backend": "opencode", "url": base_url(),
                                  "default_model": default_model(), "models": [default_model()],
                                  "default_model_installed": bool(cfg)}
        if not cfg:
            out_oc["error"] = _NOT_CONFIGURED
        return out_oc
    if backend() == "publik":
        has_key = bool(request_key())
        out: dict[str, Any] = {"ok": bool(publik_base()) and has_key, "backend": "publik", "url": publik_base(),
                               "default_model": publik_model(), "models": [publik_model()],
                               "default_model_installed": True, "signed_in": has_key}
        if not has_key:
            out["error"] = _SIGN_IN
        return out
    out = {"ok": False, "backend": "ollama", "url": base_url(), "default_model": default_model()}
    try:
        names = models(timeout)
        out.update(ok=True, models=names, default_model_installed=default_model() in names)
    except LLMError as e:
        out["error"] = e.message
    return out


if __name__ == "__main__":  # quick self-test: python engine/llm_provider.py
    print(json.dumps(status(), indent=2))
    r = chat([{"role": "user", "content": "Reply with the single word: ready"}], model=FAST_MODEL,
             options={"num_predict": 8})
    print("plain:", repr(r.content), r.duration_ms, "ms")
    r = chat(
        [{"role": "user", "content": "Rate the sentence 'The cat sat.' for clarity from 1 to 10."}],
        model=FAST_MODEL,
        json_schema={"type": "object", "properties": {"score": {"type": "integer"}}, "required": ["score"]},
    )
    print("json:", r.data, r.duration_ms, "ms")
    print("stream:", "".join(chat([{"role": "user", "content": "Count 1 to 3."}], model=FAST_MODEL, stream=True,
                                  options={"num_predict": 20})))
