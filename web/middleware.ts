// Inkcheck's gate: every page and API route needs a valid Deploro session AND an entry on the invite list.
// Pages without one go to /login (or /no-access); API routes answer 401/403 JSON.
// The signed-in person reaches route handlers as x-inkcheck-* request headers. They are always overwritten here,
// so a browser can never set them itself.
import { NextResponse, type NextRequest } from "next/server";
import { accessFor } from "@/lib/auth/access";
import { SESSION_COOKIE, checkSession } from "@/lib/auth/deploro";

const PUBLIC_PAGES = new Set(["/login", "/forgot-password", "/reset-password", "/no-access"]);
// AI assistants call these with a bearer token (or to get one), never with the session cookie: each route checks its
// own caller. The consent page, /oauth/authorize, is NOT here: a person must be signed in to approve a connection.
const ASSISTANT_ROUTES = /^\/(mcp|api\/oauth\/(register|token|revoke)|\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/.*)?)$/;
const USER_HEADERS = ["x-inkcheck-user-id", "x-inkcheck-user-email", "x-inkcheck-role"];

function deny(req: NextRequest, status: 401 | 403 | 503, code: string, message: string, page: string) {
  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });
  }
  const url = new URL(page, req.url);
  if (page === "/login" && req.nextUrl.pathname !== "/") url.searchParams.set("next", req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const token = req.cookies.get(SESSION_COOKIE)?.value;

  // Deploro's confirmation and reset links land on the Site URL itself (https://<app>/?reset_token=...&verified=1),
  // not on /reset-password. Send them there with the query intact, before the sign-in gate drops the token.
  if (req.nextUrl.searchParams.has("reset_token") && pathname !== "/reset-password") {
    const url = req.nextUrl.clone();
    url.pathname = "/reset-password";
    return NextResponse.redirect(url);
  }

  if (ASSISTANT_ROUTES.test(pathname)) {
    const headers = new Headers(req.headers);
    for (const h of USER_HEADERS) headers.delete(h);
    return NextResponse.next({ request: { headers } });
  }

  if (PUBLIC_PAGES.has(pathname)) {
    // A signed-in person who opens /login goes to the app instead.
    if (pathname === "/login" && token && (await checkSession(token)).status === "valid") {
      return NextResponse.redirect(new URL("/", req.url));
    }
    const headers = new Headers(req.headers);
    for (const h of USER_HEADERS) headers.delete(h);
    return NextResponse.next({ request: { headers } });
  }

  const session = token ? await checkSession(token) : ({ status: "invalid" } as const);
  if (session.status === "unavailable") {
    return deny(req, 503, "auth_unavailable", "The sign-in service did not answer. Try again in a minute.", "/login?error=unavailable");
  }
  if (session.status !== "valid") {
    const res = deny(req, 401, "sign_in_required", "Sign in to use Inkcheck.", "/login");
    if (token) res.cookies.delete(SESSION_COOKIE);
    return res;
  }

  let access;
  try {
    access = await accessFor(session.user.email);
  } catch {
    return deny(req, 503, "auth_unavailable", "Could not check your access right now. Try again in a minute.", "/login?error=unavailable");
  }
  if (!access) return deny(req, 403, "no_access", "This account has no access to Inkcheck. Access is by invitation only.", "/no-access");

  const headers = new Headers(req.headers);
  headers.set("x-inkcheck-user-id", session.user.id);
  headers.set("x-inkcheck-user-email", session.user.email.trim().toLowerCase());
  headers.set("x-inkcheck-role", access.role);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Everything but Next's static files and the public files served by the assets binding.
  matcher: ["/((?!_next/static|_next/image|icon.svg|favicon.ico|robots.txt|api/writing-studio/harper/).*)"],
};
