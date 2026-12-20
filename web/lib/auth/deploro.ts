// Deploro Auth for Inkcheck (end users of the "inkcheck" project). No Node-only imports: middleware loads this file.
// Adapted from PX Rank's lib/deploro.ts.

export const SESSION_COOKIE = "inkcheck-session";
export const PROJECT_SLUG = process.env.DEPLORO_PROJECT_SLUG?.trim() || "inkcheck";

// The platform names each project's end-user session cookie after the slug. It is NOT `deploro_session`.
export const PLATFORM_SESSION_COOKIE = `gallium_project_session_${PROJECT_SLUG}`;

/** A required setting, or a clear error naming it (instead of requests to `undefined/...`). */
export function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function authUrl(path: string) {
  const base = (process.env.DEPLORO_BASE_URL?.trim() || "https://api.deploro.com").replace(/\/+$/, "");
  return `${base}/auth/${PROJECT_SLUG}${path}`;
}

// Set-Cookie must be read unfolded: a comma-joined get('set-cookie') splits JWTs and cookie dates apart.
function setCookieHeaders(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[]; getAll?: (name: string) => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  if (typeof headers.getAll === "function") return headers.getAll("set-cookie");
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

export function extractSessionToken(res: Response): string | null {
  const pairs = setCookieHeaders(res).map((cookie) => {
    const [pair] = cookie.split(";");
    const eq = pair.indexOf("=");
    return eq === -1 ? { name: "", value: "" } : { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() };
  });
  const named = pairs.find((c) => c.name === PLATFORM_SESSION_COOKIE && c.value);
  if (named) return named.value;
  const prefixed = pairs.find((c) => c.name.startsWith("gallium_project_session") && c.value);
  return prefixed ? prefixed.value : null;
}

/**
 * A call to the project's /auth/<slug>/* routes. With `clientIp`, the server token makes the platform count each
 * person's sign-in attempts separately instead of all of them under the server's address.
 */
export async function deployAuthFetch(
  path: string,
  init: RequestInit & { sessionToken?: string; clientIp?: string | null } = {},
): Promise<Response> {
  const { sessionToken, clientIp, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (rest.body) headers.set("Content-Type", "application/json");
  if (sessionToken) headers.set("Cookie", `${PLATFORM_SESSION_COOKIE}=${sessionToken}`);
  const serverToken = process.env.DEPLORO_API_TOKEN?.trim();
  if (clientIp && serverToken) {
    headers.set("X-Deploro-Server-Token", serverToken);
    headers.set("X-Deploro-Client-IP", clientIp);
  }
  return fetch(authUrl(path), { ...rest, headers, cache: "no-store" });
}

export interface EndUser {
  id: string;
  email: string;
  name?: string;
}

/** `invalid` justifies dropping the cookie; `unavailable` (platform blip) denies access but keeps it. */
export type SessionCheck = { status: "valid"; user: EndUser } | { status: "invalid" } | { status: "unavailable" };

// Each platform session check is a round trip; only valid answers are remembered, briefly.
const SESSION_MEMO_MS = 30_000;
const validSessions = new Map<string, { user: EndUser; expires: number }>();

export async function checkSession(token: string): Promise<SessionCheck> {
  if (!token) return { status: "invalid" };
  const remembered = validSessions.get(token);
  if (remembered && remembered.expires > Date.now()) return { status: "valid", user: remembered.user };
  validSessions.delete(token);

  let res: Response;
  try {
    res = await deployAuthFetch("/session", { sessionToken: token });
  } catch {
    return { status: "unavailable" };
  }
  if (res.status === 401 || res.status === 403) return { status: "invalid" };
  if (!res.ok) return { status: "unavailable" };
  try {
    const body = (await res.json()) as { user?: EndUser } & Partial<EndUser>;
    const user = body.user ?? (body as EndUser);
    if (!user?.id || !user.email) return { status: "invalid" };
    if (validSessions.size > 500) validSessions.clear();
    validSessions.set(token, { user, expires: Date.now() + SESSION_MEMO_MS });
    return { status: "valid", user };
  } catch {
    return { status: "unavailable" };
  }
}

export function forgetSession(token: string | undefined) {
  if (token) validSessions.delete(token);
}
