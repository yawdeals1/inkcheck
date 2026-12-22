"use server";
// The consent page's answer, and Remove on the Connections page. Both act as the signed-in person.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/user";
import { logError, publicOrigin } from "./http";
import { findClient, issueCode, revokeConnection } from "./oauth";
import { redirectAllowed, redirectWith, validChallenge } from "./rules";

const PAGE = "/dashboard/settings/connections";
const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : undefined;
};

/** The hidden fields come back from a browser, so everything the page checked is checked again. */
export async function answerConsent(fd: FormData): Promise<void> {
  const user = await requireUser();
  const uri = field(fd, "redirect_uri") ?? "";
  const challenge = field(fd, "code_challenge");
  const state = field(fd, "state");
  const client = await findClient(field(fd, "client_id"));
  if (!client || !redirectAllowed(uri, client.redirect_uris) || !validChallenge(challenge)) redirect(PAGE);
  const iss = publicOrigin(await headers());
  if (field(fd, "decision") !== "allow") redirect(redirectWith(uri, { error: "access_denied", state, iss }));
  let answer: Record<string, string>;
  try {
    answer = { code: await issueCode(user, client, uri, challenge as string) };
  } catch (e) {
    logError("oauth.consent", e);
    answer = { error: "server_error" };
  }
  redirect(redirectWith(uri, { ...answer, state, iss }));
}

export async function removeConnection(fd: FormData): Promise<void> {
  const user = await requireUser();
  const id = field(fd, "id") ?? "";
  if (/^[0-9a-f-]{36}$/i.test(id)) await revokeConnection(user.id, id);
  revalidatePath(PAGE);
}
