// Responses of the MCP endpoint and the OAuth routes that assistants call. They authenticate with bearer tokens, never
// with cookies, so any origin may call them (browser-based MCP clients need CORS).
import { SCOPE, SCOPES_SUPPORTED } from "./rules";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...init.headers },
  });
}

export const empty = (status: number) => new Response(null, { status, headers: CORS });
export const preflight = () => empty(204);

/** Errors only: one JSON line that says where. Never the person's text, a token or a request body. */
export function logError(scope: string, e: unknown, context: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ level: "error", scope, message: e instanceof Error ? e.message : String(e), ...context }));
}

/** A small request body as text; null when it is larger than `limit`. */
export async function readBody(req: Request, limit: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) return null;
  const body = await req.text();
  return body.length > limit ? null : body;
}

/**
 * The app's public origin. It names the sign-in endpoints in the OAuth documents, so it comes from the Host header
 * that Cloudflare routed on, never from X-Forwarded-Host, which a caller can set to anything.
 */
export function publicOrigin(h: Headers): string {
  const configured = process.env.INKCHECK_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const host = h.get("host") ?? "localhost:3100";
  return `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
}

/** RFC 9728: /mcp's 401 points here, and this points to Inkcheck's own sign-in. */
export const protectedResource = (origin: string) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: "Inkcheck",
});

/** RFC 8414. */
export const authorizationServer = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  // Public clients prove themselves with PKCE only; ChatGPT can sign its requests with a key from its client document.
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  token_endpoint_auth_signing_alg_values_supported: ["RS256"],
  revocation_endpoint_auth_methods_supported: ["none"],
  client_id_metadata_document_supported: true,
  // RFC 9207: the answer names its issuer. Codex uses its fixed callback address only when a server says so.
  authorization_response_iss_parameter_supported: true,
  scopes_supported: SCOPES_SUPPORTED,
});
