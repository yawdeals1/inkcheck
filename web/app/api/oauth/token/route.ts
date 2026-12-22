// OAuth token endpoint: a code and its PKCE verifier, or a refresh token, for a new access token (1 hour) and refresh
// token (30 days).
import { json, logError, preflight, publicOrigin, readBody } from "@/lib/mcp/http";
import { clientKeys, exchangeCode, findClient, refreshTokens } from "@/lib/mcp/oauth";
import { CLIENT_ASSERTION_TYPE, assertionClientId, verifyClientAssertion } from "@/lib/mcp/rules";

export const dynamic = "force-dynamic";
const fail = (status: number, error: string, error_description: string) => json({ error, error_description }, { status });

export async function POST(req: Request) {
  const body = await readBody(req, 16 * 1024);
  if (body === null) return fail(400, "invalid_request", "The request is too large.");
  const p = new URLSearchParams(body);
  let clientId = p.get("client_id");
  try {
    // private_key_jwt (ChatGPT): the client is named in a signed assertion, and may send no client_id.
    const assertion = p.get("client_assertion");
    if (assertion) {
      const claimed = p.get("client_assertion_type") === CLIENT_ASSERTION_TYPE ? assertionClientId(assertion) : null;
      if (!claimed || (clientId && clientId !== claimed)) return fail(401, "invalid_client", "The client assertion does not name this client.");
      clientId = claimed;
    }
    const client = await findClient(clientId);
    if (!client) return fail(401, "invalid_client", "Unknown client_id. Register the client first.");
    if (assertion) {
      const origin = publicOrigin(req.headers);
      const keys = await clientKeys(client);
      if (!keys || !(await verifyClientAssertion(assertion, client.client_id, keys, [`${origin}/api/oauth/token`, origin, `${origin}/`]))) {
        return fail(401, "invalid_client", "The client assertion could not be verified.");
      }
    }

    const grant = p.get("grant_type");
    let result;
    if (grant === "authorization_code") {
      const code = p.get("code"), redirectUri = p.get("redirect_uri"), verifier = p.get("code_verifier");
      if (!code || !redirectUri || !verifier) return fail(400, "invalid_request", "code, redirect_uri and code_verifier are required.");
      result = await exchangeCode({ code, clientId: client.client_id, redirectUri, verifier });
    } else if (grant === "refresh_token") {
      const refreshToken = p.get("refresh_token");
      if (!refreshToken) return fail(400, "invalid_request", "refresh_token is required.");
      result = await refreshTokens({ refreshToken, clientId: client.client_id });
    } else {
      return fail(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
    }
    return result.ok ? json(result.tokens) : fail(400, result.error, result.description);
  } catch (e) {
    logError("oauth.token", e);
    return fail(500, "server_error", "Could not issue a token. Try again.");
  }
}

export const OPTIONS = preflight;
