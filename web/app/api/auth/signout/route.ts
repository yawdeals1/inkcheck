// POST: end the Deploro session and clear the cookie. The page then goes to /login.
import { cookies } from "next/headers";
import { SESSION_COOKIE, deployAuthFetch, forgetSession } from "@/lib/auth/deploro";

export const dynamic = "force-dynamic";

export async function POST() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await deployAuthFetch("/logout", { method: "POST", sessionToken: token }).catch(() => undefined);
  forgetSession(token);
  store.delete(SESSION_COOKIE);
  return Response.json({ ok: true });
}
