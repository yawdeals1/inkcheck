"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { removeConnection } from "@/lib/mcp/actions";
import type { Connection } from "@/lib/mcp/oauth";
import { SectionTitle, SettingsCard } from "./settings-shell";

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function CopyLine({ value, label }: { value: string; label: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ kind: "error", message: "Could not copy. Select the text and copy it yourself." });
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-xl border border-gray-100 bg-white py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre py-1 font-mono text-[12px] leading-5 text-ink">{value}</code>
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${label}`} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-black/[0.04] hover:text-ink focus-ring">
        {copied ? <Check className="size-4" strokeWidth={1.75} /> : <Copy className="size-4" strokeWidth={1.75} />}
      </button>
      <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
    </div>
  );
}

function Client({ name, where, open, children }: { name: string; where: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group border-b border-gray-50 last:border-0">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-5 py-3.5 focus-ring [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-[14px] font-medium text-ink">{name}</span>
          <span className="block text-[12px] text-muted">{where}</span>
        </span>
        <span aria-hidden className="text-muted transition-transform group-open:rotate-90">›</span>
      </summary>
      <div className="space-y-3 px-5 pb-5 text-[13px] leading-5 text-muted [&_b]:font-medium [&_b]:text-ink">{children}</div>
    </details>
  );
}

const steps = "list-decimal space-y-1.5 pl-5";

/** Settings > Connections: how to add Inkcheck to an AI assistant, and the assistants that are connected. */
export function ConnectionsSettings({ url, connections }: { url: string; connections: Connection[] | null }) {
  return (
    <div data-testid="connections-settings">
      <SectionTitle>Use Inkcheck in your AI assistant</SectionTitle>
      <SettingsCard className="space-y-3 p-5">
        <p className="text-[13px] leading-5 text-muted">
          Ask Claude, ChatGPT or Codex to check a text for AI writing, humanize it, look for copied passages, check its references or proofread it. Add this address, then sign in to
          Inkcheck when the assistant asks.
        </p>
        <CopyLine value={url} label="the server address" />
        <p className="text-[12px] leading-5 text-muted">
          The assistant works as you: it can run checks, and read and save scans. Tools that need a language model use the key from Settings → AI model. Inkcheck keeps a text you
          humanize, and the result of a check that takes long, for at least a day so the assistant can pick it up, and then deletes it.
        </p>
      </SettingsCard>

      <SectionTitle className="mt-10">Set up</SectionTitle>
      <SettingsCard className="p-0">
        <Client name="Claude" where="claude.ai, the desktop app and the phone apps" open>
          <ol className={steps}>
            <li>In Claude, open <b>Customize → Connectors</b>. On a Team or Enterprise plan, an owner adds it in <b>Organization settings → Connectors</b>.</li>
            <li>Choose <b>Add custom connector</b>, name it Inkcheck and paste the address above.</li>
            <li>Choose <b>Connect</b>, sign in to Inkcheck and choose <b>Allow</b>.</li>
          </ol>
        </Client>
        <Client name="Claude Code" where="Terminal and editors">
          <p>Run this once:</p>
          <CopyLine value={`claude mcp add --transport http --scope user inkcheck ${url}`} label="the Claude Code command" />
          <p>Then sign in: type <code className="font-mono text-[12px] text-ink">/mcp</code> in Claude Code, choose <b>inkcheck</b> and <b>Authenticate</b>.</p>
        </Client>
        <Client name="ChatGPT" where="chatgpt.com, in a browser">
          <ol className={steps}>
            <li>Go to <a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">chatgpt.com/plugins</a>, choose <b>+</b> and then <b>Add custom MCP server</b>. If it isn&apos;t there, turn on developer mode in ChatGPT&apos;s settings, or ask your workspace admin.</li>
            <li>Name it Inkcheck, paste the address above under <b>Server URL</b> and choose <b>OAuth</b>.</li>
            <li>Accept the warning, choose <b>Create as a plugin</b> and install it. Sign in to Inkcheck and choose <b>Allow</b>.</li>
            <li>In a chat, type <b>@</b> and choose Inkcheck.</li>
          </ol>
        </Client>
        <Client name="Codex" where="Terminal, desktop app and editors">
          <p>Run this once. It opens your browser to sign in:</p>
          <CopyLine value={`codex mcp add inkcheck --url ${url}`} label="the Codex command" />
          <p>To sign in again later, or if the browser didn&apos;t open:</p>
          <CopyLine value="codex mcp login inkcheck" label="the Codex sign-in command" />
          <p>In the desktop app: <b>Settings → MCP servers → Add server</b>, choose <b>Streamable HTTP</b>, paste the address, save, restart and choose <b>Authenticate</b>.</p>
        </Client>
      </SettingsCard>

      <SectionTitle className="mt-10">Connected{connections?.length ? ` (${connections.length})` : ""}</SectionTitle>
      <SettingsCard className="p-0">
        {connections === null ? (
          <p className="px-5 py-4 text-[13px] text-red-500">Could not load your connections. Reload the page to try again.</p>
        ) : connections.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-muted">Nothing is connected yet.</p>
        ) : (
          <ul>
            {connections.map((c) => (
              <li key={c.grantId} className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-50 px-5 py-3.5 last:border-0">
                <div className="min-w-0">
                  <p className="truncate text-[14px] text-ink">{c.name}{c.host ? <span className="text-muted"> · {c.host}</span> : null}</p>
                  <p className="text-[12px] text-muted">Connected {fmt(c.connectedAt)} · {c.lastUsedAt ? `last used ${fmt(c.lastUsedAt)}` : "not used yet"}</p>
                </div>
                <form action={removeConnection}>
                  <input type="hidden" name="id" value={c.grantId} />
                  <button aria-label={`Remove ${c.name}`} className={buttonClass("white", "sm", "text-red-500")}>Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>
    </div>
  );
}
