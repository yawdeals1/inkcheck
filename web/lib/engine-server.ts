// Calls to the engine from the server: the proxy (app/api/engine) and the MCP tools share the engine key and the
// person's language model settings from here. Neither the engine key nor the OpenCode key ever reaches a browser.
import { llmConfigFor, sessionIdFor } from "@/lib/llm/settings";

export const ENGINE = (process.env.LITMUS_ENGINE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");

/** Engine routes that never call a language model: no need to look up the person's key. */
const NO_LLM = /^(health|examples|calibration|detect(\/batch)?|extract)$/;

/** Adds the engine key and, for routes that use a language model, the person's key and model. */
export async function setEngineHeaders(headers: Headers, userId: string, route: string): Promise<void> {
  if (process.env.LITMUS_ENGINE_SECRET) headers.set("authorization", `Bearer ${process.env.LITMUS_ENGINE_SECRET}`);
  if (NO_LLM.test(route)) return;
  const llm = await llmConfigFor(userId).catch(() => null);
  if (!llm) return;
  headers.set("x-llm-key", llm.key);
  headers.set("x-llm-model", llm.model);
  headers.set("x-llm-api", llm.api);
  headers.set("x-llm-base", llm.base);
  headers.set("x-llm-session", await sessionIdFor(userId, route.split("/")[0] || "engine"));
}

export class EngineCallError extends Error {
  constructor(public code: string, message: string, public status: number) {
    super(message);
    this.name = "EngineCallError";
  }
}

/** One JSON call for this person. Throws EngineCallError with the engine's own code and message. */
export async function engineCall<T>(userId: string, route: string, json?: unknown): Promise<T> {
  const headers = new Headers({ accept: "application/json" });
  if (json !== undefined) headers.set("content-type", "application/json");
  await setEngineHeaders(headers, userId, route);
  let res: Response;
  try {
    // Modal answers a request that runs past 150 s with a 303 to a result URL on the same host: follow it.
    res = await fetch(`${ENGINE}/v1/${route}`, {
      method: json === undefined ? "GET" : "POST",
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      redirect: "follow",
      cache: "no-store",
    });
  } catch {
    throw new EngineCallError("engine_unreachable", "The Inkcheck engine did not answer. It may be starting up (up to a minute after a quiet period). Try again.", 502);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok || !body) {
    throw new EngineCallError(body?.error?.code ?? `http_${res.status}`, body?.error?.message ?? `The Inkcheck engine answered with HTTP ${res.status}. Try again.`, res.status);
  }
  return body;
}
