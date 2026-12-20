// Inkcheck is invite-only. Deploro's signup endpoint is public and can't be turned off, so a platform account alone
// proves nothing: every request is checked against this list (table inkcheck_access), keyed on the confirmed email.
// Only an administrator adds rows (Settings → Members). Middleware loads this file: nothing Node-only.
import { studioFind, studioUpdate } from "./studio";

export interface AccountAccess {
  id: string;
  email: string;
  role: "admin" | "user";
  invited_by: string | null;
  invited_at: string;
  joined_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

const ACCESS_MEMO_MS = 30_000;
const memo = new Map<string, { access: AccountAccess | null; expires: number }>();

export function forgetAccess(email: string) {
  memo.delete(email.trim().toLowerCase());
}

export function findAccessByEmail(email: string): Promise<AccountAccess | null> {
  return studioFind<AccountAccess>("inkcheck_access", { email: email.trim().toLowerCase() });
}

/** The person's entry on the invite list, or null when they have none (or it was revoked). Throws when the store is down. */
export async function accessFor(email: string): Promise<AccountAccess | null> {
  const key = email.trim().toLowerCase();
  const hit = memo.get(key);
  if (hit && hit.expires > Date.now()) return hit.access;
  const row = await findAccessByEmail(key);
  const access = row && !row.revoked_at ? row : null;
  if (access && !access.joined_at) {
    const now = new Date().toISOString();
    await studioUpdate("inkcheck_access", access.id, { joined_at: now, updated_at: now }).catch(() => undefined);
    access.joined_at = now;
  }
  if (memo.size > 500) memo.clear();
  memo.set(key, { access, expires: Date.now() + ACCESS_MEMO_MS });
  return access;
}
