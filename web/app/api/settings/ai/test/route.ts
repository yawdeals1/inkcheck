// POST: one tiny call to the person's model with their key, to check that both work.
import { userFrom, unauthorized } from "@/lib/auth/user";
import { llmConfigFor, OPENCODE_USER_AGENT, sessionIdFor } from "@/lib/llm/settings";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = userFrom(req);
  if (!user) return unauthorized();
  const cfg = await llmConfigFor(user.id).catch(() => null);
  if (!cfg) return Response.json({ ok: false, message: "Add an API key and pick a model first." }, { status: 400 });

  const messages = [{ role: "user", content: "Reply with the single word: ready" }];
  // OpenCode Go refuses requests without a session ID, and asks clients to name themselves.
  const common = { "content-type": "application/json", "user-agent": OPENCODE_USER_AGENT, "x-opencode-session": await sessionIdFor(user.id, "test") };
  const t0 = Date.now();
  const res =
    cfg.api === "messages"
      ? await fetch(`${cfg.base}/messages`, {
          method: "POST",
          headers: { ...common, "x-api-key": cfg.key, authorization: `Bearer ${cfg.key}`, "anthropic-version": "2023-06-01" },
          body: JSON.stringify({ model: cfg.model, max_tokens: 1024, messages }),
          signal: AbortSignal.timeout(60_000),
        }).catch(() => null)
      : await fetch(`${cfg.base}/chat/completions`, {
          method: "POST",
          headers: { ...common, authorization: `Bearer ${cfg.key}` },
          body: JSON.stringify({ model: cfg.model, max_tokens: 1024, messages }),
          signal: AbortSignal.timeout(60_000),
        }).catch(() => null);
  if (!res) return Response.json({ ok: false, message: "OpenCode Go did not answer within 60 seconds." }, { status: 502 });
  const body = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok) {
    const msg =
      res.status === 401 || res.status === 403
        ? "OpenCode Go refused the API key."
        : res.status === 429
          ? "OpenCode Go says you hit a usage or rate limit."
          : String(body?.error?.message ?? body?.error ?? `OpenCode Go answered HTTP ${res.status}.`).replaceAll(cfg.key, "[key]");
    return Response.json({ ok: false, message: msg.slice(0, 300) }, { status: 200 });
  }
  const reply =
    cfg.api === "messages"
      ? (body?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("")
      : body?.choices?.[0]?.message?.content ?? "";
  return Response.json({ ok: true, model: cfg.model, ms: Date.now() - t0, reply: String(reply).slice(0, 80) });
}
