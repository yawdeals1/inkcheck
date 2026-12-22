import type { ReactNode } from "react";
import { AuthShell } from "@/components/auth/auth-forms";
import { buttonClass } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/user";
import { answerConsent } from "@/lib/mcp/actions";
import { findClient } from "@/lib/mcp/oauth";
import { redirectAllowed, validChallenge } from "@/lib/mcp/rules";

export const metadata = { title: "Connect an assistant" };
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function Problem({ children }: { children: ReactNode }) {
  return (
    <AuthShell title="This link doesn't work" subtitle="Start connecting again from your AI assistant.">
      <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-500">{children}</p>
    </AuthShell>
  );
}

/**
 * Where Claude, ChatGPT, Codex and other MCP clients send a person to connect Inkcheck (the OAuth authorization
 * endpoint). middleware.ts signs the person in first. Opening the page changes nothing: the code is made by the form's
 * answer. A bad request is explained here and never sent back, so a link can't bounce a person to an unknown address.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const q = await searchParams;
  const client = await findClient(one(q.client_id));
  if (!client) return <Problem>Inkcheck doesn&apos;t know the app that asks for access.</Problem>;
  const uri = one(q.redirect_uri) ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : "");
  if (!redirectAllowed(uri, client.redirect_uris)) return <Problem>The app&apos;s return address is not the one it registered.</Problem>;
  const challenge = one(q.code_challenge);
  if (one(q.response_type) !== "code" || one(q.code_challenge_method) !== "S256" || !validChallenge(challenge)) {
    return <Problem>The app sent a sign-in request that Inkcheck doesn&apos;t support.</Problem>;
  }
  const state = one(q.state);
  const back = new URL(uri);
  const local = back.protocol === "http:";

  return (
    <AuthShell title={`Connect ${client.client_name}?`} subtitle={<>Signed in as <span className="break-all text-ink">{user.email}</span></>}>
      <div className="space-y-4 text-[13px] leading-5 text-muted">
        <div>
          <p className="font-medium text-ink">It will be able to</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>run Inkcheck&apos;s checks and rewrites on texts you give it, with your OpenCode Go key where a language model is needed</li>
            <li>read your saved scans and save new ones</li>
          </ul>
        </div>
        <div>
          <p className="font-medium text-ink">It won&apos;t be able to</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>see your password or your API key</li>
            <li>delete scans, change settings or invite people</li>
          </ul>
        </div>
        <p>
          You&apos;ll go back to <span className="break-all font-mono text-[12px] text-ink">{local ? "an app on this computer" : back.host || back.protocol}</span>. Only continue if you
          started this yourself. You can remove the connection in Settings → Connections.
        </p>
      </div>
      <form action={answerConsent} className="mt-6 flex flex-col gap-2">
        <input type="hidden" name="client_id" value={client.client_id} />
        <input type="hidden" name="redirect_uri" value={uri} />
        <input type="hidden" name="code_challenge" value={challenge} />
        {state !== undefined ? <input type="hidden" name="state" value={state} /> : null}
        <button type="submit" name="decision" value="allow" className={buttonClass("dark", "lg", "w-full")}>Allow</button>
        <button type="submit" name="decision" value="deny" className={buttonClass("white", "lg", "w-full")}>Cancel</button>
      </form>
    </AuthShell>
  );
}
