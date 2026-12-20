"use client";

import Link from "next/link";
import { useActionState, useState, type ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { activateInvite, requestReset, resetPassword, signIn, type FormState } from "@/lib/auth/actions";

const input =
  "h-11 w-full rounded-xl border border-gray-100 bg-white px-3.5 text-[14px] text-ink outline-none placeholder:text-placeholder focus:border-gray-300";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-sand px-4 py-16">
      <div className="w-full max-w-[400px]">
        <p className="mb-8 text-center text-[20px] font-bold tracking-[-0.02em] text-strong">Inkcheck</p>
        <div className="rounded-[20px] border border-gray-100 bg-white/80 p-7 shadow-sm">
          <h1 className="text-[22px] font-semibold leading-8 text-strong">{title}</h1>
          {subtitle ? <p className="mt-1.5 text-[13px] leading-5 text-muted">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
        </div>
        <p className="mt-6 text-center text-[12px] text-muted">Access is by invitation only.</p>
      </div>
    </main>
  );
}

function Message({ state }: { state: FormState }) {
  if (!state) return null;
  if (state.error) return <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-500">{state.error}</p>;
  if (state.notice) return <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-[13px] text-green-600">{state.notice}</p>;
  return null;
}

function Submit({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <button type="submit" disabled={pending} className={buttonClass("dark", "lg", "w-full")}>
      {pending ? "Please wait…" : children}
    </button>
  );
}

export function LoginForm({ next, notice }: { next?: string; notice?: string }) {
  const [mode, setMode] = useState<"signin" | "invite">("signin");
  const [state, action, pending] = useActionState(signIn, notice ? { error: notice } : null);
  const [inviteState, inviteAction, invitePending] = useActionState(activateInvite, null);

  if (mode === "invite") {
    return (
      <form action={inviteAction} className="flex flex-col gap-3">
        <p className="text-[13px] leading-5 text-muted">
          Enter the email you were invited with. We&apos;ll send a link to choose your password.
        </p>
        <input name="email" type="email" required autoComplete="email" placeholder="you@example.com" className={input} />
        <Message state={inviteState} />
        <Submit pending={invitePending}>Send my link</Submit>
        <button type="button" onClick={() => setMode("signin")} className="mt-1 text-[13px] text-muted hover:text-ink">
          Back to sign in
        </button>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="next" value={next ?? "/"} />
      <input name="email" type="email" required autoComplete="email" placeholder="Email" className={input} />
      <input name="password" type="password" required autoComplete="current-password" placeholder="Password" className={input} />
      <Message state={state} />
      <Submit pending={pending}>Sign in</Submit>
      <div className="mt-1 flex items-center justify-between text-[13px]">
        <button type="button" onClick={() => setMode("invite")} className="text-muted hover:text-ink">
          Invited? Set up your password
        </button>
        <Link href="/forgot-password" className="text-muted hover:text-ink">
          Forgot password?
        </Link>
      </div>
    </form>
  );
}

export function ForgotForm() {
  const [state, action, pending] = useActionState(requestReset, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input name="email" type="email" required autoComplete="email" placeholder="Email" className={input} />
      <Message state={state} />
      <Submit pending={pending}>Send reset link</Submit>
      <Link href="/login" className="mt-1 text-center text-[13px] text-muted hover:text-ink">
        Back to sign in
      </Link>
    </form>
  );
}

export function ResetForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPassword, token ? null : { error: "This link is invalid or has expired. Request a new one." });
  if (state?.notice) {
    return (
      <div className="flex flex-col gap-4">
        <Message state={state} />
        <Link href="/login" className={buttonClass("dark", "lg", "w-full")}>
          Go to sign in
        </Link>
      </div>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <input name="password" type="password" required minLength={10} autoComplete="new-password" placeholder="New password (10+ characters)" className={input} />
      <input name="confirm" type="password" required minLength={10} autoComplete="new-password" placeholder="Repeat the password" className={input} />
      <Message state={state} />
      <Submit pending={pending}>Save password</Submit>
    </form>
  );
}
