"use server";
// Sign-in actions (public pages). There is no signup: an account exists only for an email an administrator put on
// the invite list. "Set up my password" sends Deploro's confirmation link to an invited email, and to no other.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { findAccessByEmail } from "./access";
import { SESSION_COOKIE, deployAuthFetch, extractSessionToken, forgetSession } from "./deploro";

export type FormState = { error?: string; notice?: string } | null;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 10;

function readEmail(fd: FormData): string | null {
  const v = String(fd.get("email") ?? "").trim();
  return v.length <= 320 && EMAIL.test(v) ? v : null;
}

async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("cf-connecting-ip") || h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}

function safeNext(v: FormDataEntryValue | null): string {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/login") ? s : "/";
}

export async function signIn(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = readEmail(fd);
  const password = String(fd.get("password") ?? "");
  if (!email || !password || password.length > 1024) return { error: "Invalid email or password." };

  let res: Response;
  try {
    res = await deployAuthFetch("/email-password/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
      clientIp: await clientIp(),
    });
  } catch {
    return { error: "Could not reach the sign-in service. Please try again." };
  }
  if (res.status === 429) return { error: "Too many attempts. Wait a few minutes and try again." };
  if (res.status === 403) return { error: "Confirm your email with the link we sent you, then choose a password." };
  if (!res.ok) return { error: "Invalid email or password." };

  const token = extractSessionToken(res);
  if (!token) return { error: "Signed in, but the session could not be started. Please try again." };

  // Invite-only: refuse accounts that aren't on the list, and end the platform session that just opened.
  const access = await findAccessByEmail(email).catch(() => undefined);
  if (access === undefined || !access || access.revoked_at) {
    await deployAuthFetch("/logout", { method: "POST", sessionToken: token }).catch(() => undefined);
    return {
      error: access === undefined
        ? "Could not check your access right now. Please try again."
        : "This account has no access to Inkcheck. Access is by invitation only.",
    };
  }

  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7,
    path: "/",
  });
  redirect(safeNext(fd.get("next")));
}

export async function signOut(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await deployAuthFetch("/logout", { method: "POST", sessionToken: token }).catch(() => undefined);
  forgetSession(token);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}

/**
 * "I was invited: set up my password". For an email on the invite list, Deploro's email+password signup sends its
 * confirmation link, which lands on /reset-password?verified=1 where the person chooses a password. For any other
 * email nothing is sent. The answer is the same either way, so the page never reveals who is invited.
 */
export async function activateInvite(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = readEmail(fd);
  if (!email) return { error: "Enter a valid email address." };
  const done: FormState = { notice: "If this email was invited, a link to set your password is on its way. Check your inbox." };
  const access = await findAccessByEmail(email).catch(() => undefined);
  if (access === undefined) return { error: "Could not check the invite list right now. Please try again." };
  if (!access || access.revoked_at) return done;
  try {
    // Exactly one of these sends an email: signup for an address with no confirmed account yet (a confirmation
    // link that leads to choosing a password), request-reset for one that already has a confirmed account.
    const ip = await clientIp();
    await deployAuthFetch("/email-password/signup", { method: "POST", body: JSON.stringify({ email }), clientIp: ip });
    await deployAuthFetch("/email-password/request-reset", { method: "POST", body: JSON.stringify({ email }), clientIp: ip });
  } catch {
    return { error: "Could not reach the sign-in service. Please try again." };
  }
  return done;
}

export async function requestReset(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = readEmail(fd);
  if (!email) return { error: "Enter a valid email address." };
  try {
    await deployAuthFetch("/email-password/request-reset", { method: "POST", body: JSON.stringify({ email }), clientIp: await clientIp() });
  } catch {
    return { error: "Could not reach the sign-in service. Please try again." };
  }
  return { notice: "If an account exists for this email, a reset link is on its way." };
}

export async function resetPassword(_prev: FormState, fd: FormData): Promise<FormState> {
  const token = String(fd.get("token") ?? "");
  const password = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  if (!token || token.length > 4096) return { error: "This link is invalid or has expired. Request a new one." };
  if (password.length < MIN_PASSWORD) return { error: `Use at least ${MIN_PASSWORD} characters.` };
  if (password !== confirm) return { error: "The passwords do not match." };
  let res: Response;
  try {
    res = await deployAuthFetch("/email-password/reset", { method: "POST", body: JSON.stringify({ token, password }) });
  } catch {
    return { error: "Could not reach the sign-in service. Please try again." };
  }
  if (!res.ok) {
    const msg = await res.json().then((b: { error?: string }) => b?.error ?? "").catch(() => "");
    return { error: msg.toLowerCase().includes("at least") ? msg : "This link is invalid or has expired. Request a new one." };
  }
  const store = await cookies();
  forgetSession(store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  return { notice: "Password saved. Sign in with it now." };
}
