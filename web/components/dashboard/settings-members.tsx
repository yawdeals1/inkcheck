"use client";

import { useActionState } from "react";
import { buttonClass } from "@/components/ui/button";
import { inviteMember, resendInvite, restoreMember, revokeMember } from "@/lib/auth/members";
import { SectionTitle, SettingsCard } from "./settings-shell";

export interface MemberRow {
  id: string;
  email: string;
  role: "admin" | "user";
  invited_at: string;
  joined_at: string | null;
  revoked_at: string | null;
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function MembersSettings({ members, me }: { members: MemberRow[]; me: string }) {
  const [state, action, pending] = useActionState(inviteMember, null);
  return (
    <div data-testid="members-settings">
      <SectionTitle>Invite someone</SectionTitle>
      <SettingsCard className="p-5">
        <form action={action} className="flex flex-col gap-2 sm:flex-row">
          <input
            name="email"
            type="email"
            required
            placeholder="name@example.com"
            className="h-10 flex-1 rounded-xl border border-gray-100 bg-white px-3 text-[13px] text-ink outline-none focus:border-gray-300"
          />
          <button type="submit" disabled={pending} className={buttonClass("dark", "md")}>
            {pending ? "Inviting…" : "Send invite"}
          </button>
        </form>
        {state?.error ? <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-500">{state.error}</p> : null}
        {state?.notice ? <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-[13px] text-green-600">{state.notice}</p> : null}
        <p className="mt-3 text-[12px] text-muted">
          Only emails on this list can sign in. The invitee gets a link to choose their password.
        </p>
      </SettingsCard>

      <SectionTitle className="mt-10">Members ({members.filter((m) => !m.revoked_at).length})</SectionTitle>
      <SettingsCard className="p-0">
        <ul>
          {members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-50 px-5 py-3.5 last:border-0">
              <div className="min-w-0">
                <p className={`truncate text-[14px] ${m.revoked_at ? "text-muted line-through" : "text-ink"}`}>
                  {m.email} {m.email === me ? <span className="text-muted">(you)</span> : null}
                </p>
                <p className="text-[12px] text-muted">
                  {m.role === "admin" ? "Administrator · " : ""}
                  {m.revoked_at ? `Access removed ${fmt(m.revoked_at)}` : m.joined_at ? `Joined ${fmt(m.joined_at)}` : `Invited ${fmt(m.invited_at)} · not signed in yet`}
                </p>
              </div>
              {m.role !== "admin" ? (
                <div className="flex gap-2">
                  {m.revoked_at ? (
                    <form action={restoreMember}>
                      <input type="hidden" name="id" value={m.id} />
                      <button className={buttonClass("white", "sm")}>Restore</button>
                    </form>
                  ) : (
                    <>
                      {!m.joined_at ? (
                        <form action={resendInvite}>
                          <input type="hidden" name="id" value={m.id} />
                          <button className={buttonClass("white", "sm")}>Resend</button>
                        </form>
                      ) : null}
                      <form action={revokeMember}>
                        <input type="hidden" name="id" value={m.id} />
                        <button className={buttonClass("white", "sm", "text-red-500")}>Remove access</button>
                      </form>
                    </>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </SettingsCard>
    </div>
  );
}
