// OAuth token revocation (RFC 7009): an app signs out. The answer is the same for an unknown token.
import { empty, json, logError, preflight, readBody } from "@/lib/mcp/http";
import { revokeToken } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const token = new URLSearchParams((await readBody(req, 16 * 1024)) ?? "").get("token");
  if (!token) return json({ error: "invalid_request", error_description: "token is required." }, { status: 400 });
  try {
    await revokeToken(token);
    return empty(200);
  } catch (e) {
    logError("oauth.revoke", e);
    return json({ error: "server_error" }, { status: 503 });
  }
}

export const OPTIONS = preflight;
