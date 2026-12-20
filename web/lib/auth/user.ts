// The signed-in person of this request, as middleware.ts set it (server only).
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export interface InkUser {
  id: string;
  email: string;
  role: "admin" | "user";
}

function fromHeaders(h: Headers): InkUser | null {
  const id = h.get("x-inkcheck-user-id");
  const email = h.get("x-inkcheck-user-email");
  const role = h.get("x-inkcheck-role");
  if (!id || !email) return null;
  return { id, email, role: role === "admin" ? "admin" : "user" };
}

/** Route handlers: the person of this request, or null (middleware already answered 401 for anyone else). */
export function userFrom(req: Request): InkUser | null {
  return fromHeaders(req.headers);
}

/** Server components and server actions. */
export async function currentUser(): Promise<InkUser | null> {
  return fromHeaders(await headers());
}

export async function requireUser(): Promise<InkUser> {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}

export async function requireAdmin(): Promise<InkUser> {
  const u = await requireUser();
  if (u.role !== "admin") redirect("/dashboard/settings/ai");
  return u;
}

export const unauthorized = () =>
  Response.json({ error: { code: "sign_in_required", message: "Sign in to use Inkcheck." } }, { status: 401 });
