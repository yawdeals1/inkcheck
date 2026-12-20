// Per-person OpenCode Go settings (server only): the API key (encrypted at rest with SETTINGS_SECRET, AES-GCM),
// the chosen model and its wire protocol. A member with no key of their own uses an administrator's key when that
// administrator turned on "share with members". The key never goes to a browser: the page sees its last 4 characters.
import { studioGet, studioList, studioUpsert } from "@/lib/auth/studio";

export const MODELS_URL = "https://opencode.ai/inference/go/v1/models";
export type ModelApi = "chat-completions" | "messages";

export interface GoModel {
  id: string;
  name: string;
  api: ModelApi;
  base: string;
  description?: string;
  context?: number;
}

interface SettingsRow {
  user_id: string;
  email: string;
  opencode_key_enc: string | null;
  key_hint: string | null;
  model: string | null;
  model_api: string | null;
  share_with_members: boolean;
  updated_at: string;
}

/** What the settings page may see. */
export interface PublicSettings {
  hasKey: boolean;
  keyHint: string | null;
  model: string | null;
  modelApi: ModelApi | null;
  shareWithMembers: boolean;
  usingShared: boolean;     // no key of their own, an administrator's shared key is in use
  sharedModel: string | null;
}

/** What the engine gets for one request. */
export interface LlmConfig {
  key: string;
  model: string;
  api: ModelApi;
  base: string;
}

// ------------------------------------------------------------------ encryption

const enc = new TextEncoder();
const dec = new TextDecoder();
let keyPromise: Promise<CryptoKey> | null = null;

function aesKey(): Promise<CryptoKey> {
  const secret = process.env.SETTINGS_SECRET?.trim() ?? "";
  if (secret.length < 32) throw new Error("Set SETTINGS_SECRET on the server: 32 or more random characters.");
  keyPromise ??= crypto.subtle
    .digest("SHA-256", enc.encode(`inkcheck-settings\n${secret}`))
    .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
  return keyPromise;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function seal(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(plain)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

async function open(sealed: string): Promise<string | null> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(ct)));
  } catch {
    return null; // SETTINGS_SECRET changed: the person adds the key again
  }
}

// ------------------------------------------------------------------ models

let modelCache: { at: number; models: GoModel[] } | null = null;

/** Chat models of OpenCode Go that the engine can call (chat completions or Anthropic messages). Cached 10 minutes. */
export async function goModels(): Promise<GoModel[]> {
  if (modelCache && Date.now() - modelCache.at < 10 * 60_000) return modelCache.models;
  const res = await fetch(MODELS_URL, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`OpenCode answered HTTP ${res.status} for the model list.`);
  const body = (await res.json()) as { data?: Array<Record<string, any>> };
  const models: GoModel[] = [];
  for (const m of body.data ?? []) {
    if (m.type !== "chat" || typeof m.id !== "string") continue;
    if (/free$/i.test(m.id)) continue; // free contributor models answer 403 outside OpenCode's own apps
    const apis = (m.api ?? {}) as Record<string, { base_url?: string }>;
    const api: ModelApi | null = apis["chat-completions"] ? "chat-completions" : apis["messages"] ? "messages" : null;
    if (!api) continue;
    const base = apis[api]?.base_url;
    models.push({
      id: m.id,
      name: typeof m.name === "string" ? m.name : m.id,
      api,
      base: typeof base === "string" && base.startsWith("https://opencode.ai/") ? base : defaultBase(api),
      description: typeof m.description === "string" ? m.description.slice(0, 200) : undefined,
      context: typeof m.limit?.context === "number" ? m.limit.context : undefined,
    });
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  modelCache = { at: Date.now(), models };
  return models;
}

export function defaultBase(api: ModelApi) {
  return api === "messages" ? "https://opencode.ai/inference/go/anthropic/v1" : "https://opencode.ai/inference/go/openai/v1";
}

// ------------------------------------------------------------------ store

const TABLE = "inkcheck_settings";

async function row(userId: string): Promise<SettingsRow | null> {
  return studioGet<SettingsRow>(TABLE, userId);
}

async function sharedRow(): Promise<SettingsRow | null> {
  const rows = await studioList<SettingsRow>(TABLE, { filters: { share_with_members: "true" }, limit: 20, order: "updated_at.desc" });
  return rows.find((r) => r.opencode_key_enc && r.model) ?? null;
}

const apiOf = (v: string | null): ModelApi | null => (v === "messages" || v === "chat-completions" ? v : null);

export async function publicSettings(userId: string): Promise<PublicSettings> {
  const own = await row(userId);
  const hasKey = Boolean(own?.opencode_key_enc);
  const shared = hasKey ? null : await sharedRow();
  return {
    hasKey,
    keyHint: own?.key_hint ?? null,
    model: own?.model ?? null,
    modelApi: apiOf(own?.model_api ?? null),
    shareWithMembers: Boolean(own?.share_with_members),
    usingShared: !hasKey && Boolean(shared),
    sharedModel: shared?.model ?? null,
  };
}

export async function saveSettings(
  user: { id: string; email: string; role: "admin" | "user" },
  input: { apiKey?: string | null; clearKey?: boolean; model?: string | null; shareWithMembers?: boolean },
): Promise<PublicSettings> {
  const values: Record<string, unknown> = { email: user.email, updated_at: new Date().toISOString() };
  if (input.clearKey) {
    values.opencode_key_enc = null;
    values.key_hint = null;
  } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    const k = input.apiKey.trim();
    if (k.length > 500 || /\s/.test(k)) throw new Error("That does not look like an API key.");
    values.opencode_key_enc = await seal(k);
    values.key_hint = k.slice(-4);
  }
  if (input.model !== undefined) {
    if (input.model === null || input.model === "") {
      values.model = null;
      values.model_api = null;
    } else {
      const m = (await goModels()).find((x) => x.id === input.model);
      if (!m) throw new Error("OpenCode Go does not offer that model (or the engine can't call it).");
      values.model = m.id;
      values.model_api = m.api;
    }
  }
  if (typeof input.shareWithMembers === "boolean") values.share_with_members = user.role === "admin" && input.shareWithMembers;
  await studioUpsert(TABLE, "user_id", user.id, values);
  return publicSettings(user.id);
}

/** The key and model for one person's engine calls: their own, else a shared administrator key; null when neither. */
export async function llmConfigFor(userId: string): Promise<LlmConfig | null> {
  const own = await row(userId);
  const use = own?.opencode_key_enc ? own : await sharedRow();
  if (!use?.opencode_key_enc) return null;
  const key = await open(use.opencode_key_enc);
  // A person with their own key but no model picked yet: fall back to the shared row's model only when it is the same row.
  const model = use.model ?? null;
  const api = apiOf(use.model_api ?? null);
  if (!key || !model || !api) return null;
  const m = await goModels().then((all) => all.find((x) => x.id === model)).catch(() => undefined);
  return { key, model, api, base: m?.base ?? defaultBase(api) };
}
