"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { SectionTitle, SettingsCard } from "./settings-shell";

interface Settings {
  hasKey: boolean;
  keyHint: string | null;
  model: string | null;
  modelApi: string | null;
  shareWithMembers: boolean;
  usingShared: boolean;
  sharedModel: string | null;
}
interface GoModel {
  id: string;
  name: string;
  api: "chat-completions" | "messages";
  description?: string;
  context?: number;
}

const field = "h-10 w-full rounded-xl border border-gray-100 bg-white px-3 text-[13px] text-ink outline-none focus:border-gray-300";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
  return body as T;
}

export function AiSettings() {
  const { toast } = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [role, setRole] = useState<"admin" | "user">("user");
  const [models, setModels] = useState<GoModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "clear" | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    call<{ settings: Settings; role: "admin" | "user" }>("/api/settings/ai")
      .then((r) => {
        setSettings(r.settings);
        setRole(r.role);
        setModel(r.settings.model ?? "");
      })
      .catch((e) => toast({ kind: "error", message: (e as Error).message }));
    call<{ models: GoModel[] }>("/api/settings/ai/models")
      .then((r) => setModels(r.models))
      .catch((e) => setModelsError((e as Error).message));
  }, [toast]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (models ?? []).filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  }, [models, query]);

  const save = async (patch: Record<string, unknown>, kind: "save" | "clear" = "save") => {
    setBusy(kind);
    setTest(null);
    try {
      const r = await call<{ settings: Settings }>("/api/settings/ai", { method: "PUT", body: JSON.stringify(patch) });
      setSettings(r.settings);
      setModel(r.settings.model ?? "");
      setKey("");
      toast({ kind: "success", message: kind === "clear" ? "API key removed." : "Saved." });
    } catch (e) {
      toast({ kind: "error", message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    setBusy("test");
    setTest(null);
    try {
      const r = await call<{ ok: boolean; message?: string; model?: string; ms?: number }>("/api/settings/ai/test", { method: "POST" });
      setTest(r.ok ? { ok: true, message: `${r.model} answered in ${((r.ms ?? 0) / 1000).toFixed(1)} s. You're all set.` } : { ok: false, message: r.message ?? "The test failed." });
    } catch (e) {
      setTest({ ok: false, message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const selected = models?.find((m) => m.id === model) ?? null;
  const dirty = Boolean(key.trim()) || (model || null) !== (settings?.model ?? null);

  return (
    <div data-testid="ai-settings">
      <SectionTitle>AI model</SectionTitle>
      <SettingsCard className="space-y-5 p-5">
        <p className="text-[13px] leading-5 text-muted">
          The humanizer, grammar check, expert feedback, claim checks and the writing assistant run on an{" "}
          <a href="https://opencode.ai/docs/go" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
            OpenCode Go
          </a>{" "}
          model. Add your OpenCode Go API key and pick a model. The AI detector itself runs on Inkcheck&apos;s own model and needs no key.
        </p>

        {settings?.usingShared ? (
          <p className="rounded-lg bg-blue-50 px-3 py-2 text-[13px] text-blue-600">
            You&apos;re using a key shared by an administrator{settings.sharedModel ? ` (model ${settings.sharedModel})` : ""}. Add your own key to use your own plan and model.
          </p>
        ) : null}

        <div>
          <label htmlFor="oc-key" className="mb-1.5 block text-[13px] font-medium text-ink">
            API key
          </label>
          <div className="flex gap-2">
            <input
              id="oc-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={settings?.hasKey ? `Saved key ending in …${settings.keyHint ?? ""}. Paste a new one to replace it.` : "Paste your OpenCode Go API key"}
              className={field}
            />
            {settings?.hasKey ? (
              <Button variant="white" size="md" loading={busy === "clear"} onClick={() => void save({ clearKey: true }, "clear")}>
                Remove
              </Button>
            ) : null}
          </div>
          <p className="mt-1.5 text-[12px] text-muted">
            Create one at opencode.ai → your workspace → API keys. It&apos;s stored encrypted and never sent to your browser again.
          </p>
        </div>

        <div>
          <label htmlFor="oc-model-search" className="mb-1.5 block text-[13px] font-medium text-ink">
            Model
          </label>
          {modelsError ? (
            <p className="text-[13px] text-red-500">Could not load the model list: {modelsError}</p>
          ) : !models ? (
            <p className="text-[13px] text-muted">Loading the OpenCode Go models…</p>
          ) : (
            <>
              <input id="oc-model-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${models.length} models`} className={field} />
              <ul role="listbox" aria-label="Models" className="mt-2 max-h-[300px] overflow-y-auto rounded-xl border border-gray-100 bg-white">
                {shown.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={m.id === model}
                      onClick={() => setModel(m.id)}
                      className={`flex w-full flex-col items-start gap-0.5 border-b border-gray-50 px-3 py-2.5 text-left last:border-0 hover:bg-gray-50 ${m.id === model ? "bg-gray-50" : ""}`}
                    >
                      <span className="flex w-full items-center justify-between gap-3">
                        <span className="text-[13px] font-medium text-ink">{m.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-muted">{m.id}</span>
                      </span>
                      {m.description ? <span className="line-clamp-1 text-[12px] text-muted">{m.description}</span> : null}
                    </button>
                  </li>
                ))}
                {shown.length === 0 ? <li className="px-3 py-3 text-[13px] text-muted">No model matches.</li> : null}
              </ul>
              {selected ? (
                <p className="mt-1.5 text-[12px] text-muted">
                  Selected: <span className="font-medium text-ink">{selected.name}</span>
                  {selected.context ? ` · ${Math.round(selected.context / 1000)}k context` : ""}
                </p>
              ) : null}
            </>
          )}
        </div>

        {role === "admin" ? (
          <label className="flex items-start gap-3 text-[13px] text-ink">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={Boolean(settings?.shareWithMembers)}
              disabled={!settings?.hasKey}
              onChange={(e) => void save({ shareWithMembers: e.target.checked })}
            />
            <span>
              Share my key and model with members who haven&apos;t added their own
              <span className="block text-[12px] text-muted">Their AI features will use your OpenCode Go plan.</span>
            </span>
          </label>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            variant="dark"
            size="md"
            loading={busy === "save"}
            disabled={!dirty}
            onClick={() => void save({ ...(key.trim() ? { apiKey: key.trim() } : {}), model: model || null })}
          >
            Save
          </Button>
          <Button variant="white" size="md" loading={busy === "test"} disabled={dirty || !(settings?.hasKey || settings?.usingShared)} onClick={() => void runTest()}>
            Test connection
          </Button>
        </div>
        {test ? (
          <p role="status" className={`rounded-lg px-3 py-2 text-[13px] ${test.ok ? "bg-green-50 text-green-600" : "bg-red-50 text-red-500"}`}>
            {test.message}
          </p>
        ) : null}
      </SettingsCard>
    </div>
  );
}
