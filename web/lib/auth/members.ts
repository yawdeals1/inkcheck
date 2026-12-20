"use server";
// Members (administrators only, checked in every action): invite, revoke and restore entries on the invite list.
import { revalidatePath } from "next/cache";
import { findAccessByEmail, forgetAccess, type AccountAccess } from "./access";
import { deployAuthFetch } from "./deploro";
import { StudioError, studioGet, studioInsert, studioUpdate } from "./studio";
import { requireAdmin } from "./user";

export type MemberState = { error?: string; notice?: string } | null;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PAGE = "/dashboard/settings/members";

/**
 * Deploro's email+password signup takes no password: it emails a confirmation link that lands on
 * /reset-password?verified=1, where the invitee chooses one. For an address that already has an account it sends
 * nothing, so a reset link goes out instead.
 */
async function sendInviteEmail(email: string): Promise<boolean> {
  // Exactly one of the two sends: signup (no confirmed account yet) or request-reset (confirmed account).
  try {
    const body = JSON.stringify({ email });
    const signup = await deployAuthFetch("/email-password/signup", { method: "POST", body });
    const reset = await deployAuthFetch("/email-password/request-reset", { method: "POST", body });
    return signup.ok && reset.ok;
  } catch {
    return false;
  }
}

export async function inviteMember(_prev: MemberState, fd: FormData): Promise<MemberState> {
  const admin = await requireAdmin();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  if (email.length > 320 || !EMAIL.test(email)) return { error: "Enter a valid email address." };
  const now = new Date().toISOString();
  try {
    const existing = await findAccessByEmail(email);
    if (existing) {
      await studioUpdate("inkcheck_access", existing.id, { revoked_at: null, updated_at: now });
    } else {
      await studioInsert("inkcheck_access", { email, role: "user", invited_by: admin.email, invited_at: now });
    }
    forgetAccess(email);
    const sent = await sendInviteEmail(email);
    revalidatePath(PAGE);
    return sent
      ? { notice: `Invited ${email}. They'll get an email to choose a password.` }
      : { notice: `Added ${email} to the list, but the email could not be sent. They can use "Invited? Set up your password" on the sign-in page.` };
  } catch (e) {
    if (e instanceof StudioError && e.status === 409) return { error: "That email is already on the list." };
    return { error: e instanceof Error ? e.message : "Could not invite." };
  }
}

async function row(id: string): Promise<AccountAccess | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return studioGet<AccountAccess>("inkcheck_access", id);
}

export async function revokeMember(fd: FormData): Promise<void> {
  const admin = await requireAdmin();
  const r = await row(String(fd.get("id") ?? ""));
  if (!r || r.role === "admin" || r.email === admin.email) return;
  const now = new Date().toISOString();
  await studioUpdate("inkcheck_access", r.id, { revoked_at: now, updated_at: now });
  forgetAccess(r.email);
  revalidatePath(PAGE);
}

export async function restoreMember(fd: FormData): Promise<void> {
  await requireAdmin();
  const r = await row(String(fd.get("id") ?? ""));
  if (!r) return;
  await studioUpdate("inkcheck_access", r.id, { revoked_at: null, updated_at: new Date().toISOString() });
  forgetAccess(r.email);
  revalidatePath(PAGE);
}

export async function resendInvite(fd: FormData): Promise<void> {
  await requireAdmin();
  const r = await row(String(fd.get("id") ?? ""));
  if (!r || r.revoked_at) return;
  await sendInviteEmail(r.email);
}
