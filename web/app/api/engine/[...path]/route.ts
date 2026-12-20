// One catch-all proxy: /api/engine/<path> -> <LITMUS_ENGINE_URL>/v1/<path>.
// Every method; query string kept; request body passed through (JSON and multipart with its boundary); response
// body streamed back unchanged. Feature routers (/v1/<key>/...) are reachable the same way.
//
// Inkcheck: middleware.ts already let only invited, signed-in people through. Each request gets the engine key
// (LITMUS_ENGINE_SECRET) and the person's OpenCode Go settings as x-llm-* headers, so the engine's language model
// features run on that person's key and model. Neither the engine key nor the OpenCode key ever reaches a browser.

import type { NextRequest } from "next/server";
import { userFrom, unauthorized } from "@/lib/auth/user";
import { llmConfigFor, sessionIdFor } from "@/lib/llm/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300; // a humanizer step can run for minutes

const ENGINE = (process.env.LITMUS_ENGINE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");

// Hop-by-hop headers, headers that fetch() sets itself, and headers only this proxy may set.
const DROP_REQUEST = new Set([
  "host", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer",
  "content-length", "accept-encoding", "cookie", "origin", "referer", "authorization",
  "x-publik-key", "x-llm-key", "x-llm-model", "x-llm-api", "x-llm-base", "x-llm-session",
  "x-inkcheck-user-id", "x-inkcheck-user-email", "x-inkcheck-role",
]);
const DROP_RESPONSE = new Set([
  "connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length",
  "access-control-allow-origin", "access-control-allow-credentials", "vary", "set-cookie",
]);

/** Engine routes that never call a language model: no need to look up the person's key. */
const NO_LLM = /^(health|examples|calibration|detect(\/batch)?|extract)$/;

type Ctx = { params: Promise<{ path?: string[] }> };

async function proxy(req: NextRequest, ctx: Ctx) {
  const user = userFrom(req);
  if (!user) return unauthorized();
  const { path = [] } = await ctx.params;
  if (path.some((p) => p === ".." || p === ".")) {
    return Response.json({ error: { code: "invalid_request", message: "Bad path." } }, { status: 400 });
  }
  const route = path.join("/");
  const target = `${ENGINE}/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!DROP_REQUEST.has(key.toLowerCase())) headers.set(key, value);
  });
  if (process.env.LITMUS_ENGINE_SECRET) headers.set("authorization", `Bearer ${process.env.LITMUS_ENGINE_SECRET}`);
  if (!NO_LLM.test(route)) {
    const llm = await llmConfigFor(user.id).catch(() => null);
    if (llm) {
      headers.set("x-llm-key", llm.key);
      headers.set("x-llm-model", llm.model);
      headers.set("x-llm-api", llm.api);
      headers.set("x-llm-base", llm.base);
      headers.set("x-llm-session", await sessionIdFor(user.id, path[0] ?? "engine"));
    }
  }

  const hasBody = !["GET", "HEAD"].includes(req.method);
  const body = hasBody ? await req.arrayBuffer() : undefined;
  let upstream: Response;
  try {
    // Modal answers a request that runs past 150 s with a 303 to a result URL on the same host; following it
    // (as a GET, with the same headers) waits for the result.
    upstream = await fetch(target, { method: req.method, headers, body, redirect: "follow", cache: "no-store", signal: req.signal });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === "AbortError") return new Response(null, { status: 499 });
    return Response.json(
      {
        error: {
          code: "engine_unreachable",
          message: "The Inkcheck engine did not answer. It may be starting up (up to a minute after a quiet period). Try again.",
          details: { cause: err.cause?.code || err.message },
        },
      },
      { status: 502 },
    );
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROP_RESPONSE.has(key.toLowerCase())) out.set(key, value);
  });
  out.set("cache-control", "no-store");
  out.set("x-accel-buffering", "no"); // streamed answers (chat, NDJSON, SSE) must not be buffered

  return new Response(req.method === "HEAD" ? null : upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;
export const HEAD = proxy;
