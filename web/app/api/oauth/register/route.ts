// OAuth dynamic client registration (RFC 7591). Registering gives no access: a person on the invite list still has to
// sign in and approve the client, and every code is bound to a registered address and a PKCE verifier.
import { clientIp, overLimit } from "@/lib/auth/throttle";
import { json, logError, preflight, readBody } from "@/lib/mcp/http";
import { registerClient } from "@/lib/mcp/oauth";
import { cleanClientName, validRedirectUri } from "@/lib/mcp/rules";

export const dynamic = "force-dynamic";
const fail = (status: number, error: string, error_description: string) => json({ error, error_description }, { status });

export async function POST(req: Request) {
  try {
    if (await overLimit("mcp-register", clientIp(req.headers), 30, 60 * 60_000)) return fail(429, "slow_down", "Too many registrations. Try again later.");
    const body = await readBody(req, 16 * 1024);
    let meta: Record<string, unknown> | null = null;
    try {
      meta = JSON.parse(body ?? "") as Record<string, unknown> | null;
    } catch { /* answered below */ }
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return fail(400, "invalid_client_metadata", "Send the client metadata as a JSON object of at most 16 KB.");
    const uris = meta.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every(validRedirectUri)) {
      return fail(400, "invalid_redirect_uri", "Send 1 to 10 redirect_uris: https, http to localhost, or an app scheme, without a fragment.");
    }
    const c = await registerClient(cleanClientName(meta.client_name), [...new Set(uris as string[])]);
    return json({
      client_id: c.client_id,
      client_id_issued_at: Math.floor(Date.parse(c.created_at) / 1000),
      client_name: c.client_name,
      redirect_uris: c.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, { status: 201 });
  } catch (e) {
    logError("oauth.register", e);
    return fail(500, "server_error", "The registration failed. Try again.");
  }
}

export const OPTIONS = preflight;
