// The OAuth server that signs AI assistants in to Inkcheck (server only). Adapted from PX Rank's lib/mcp.ts.
// A token acts as the person who approved it. Every request checks again that the person is still on the invite list.
import crypto from "node:crypto";
import { accessFor } from "@/lib/auth/access";
import { StudioError, studioDelete, studioFind, studioInsert, studioList, studioUpdate } from "@/lib/auth/studio";
import { isPublicHost } from "@/lib/net/public-host";
import { logError } from "./http";
import {
  ACCESS_TOKEN_SECONDS, CODE_SECONDS, KNOWN_CLIENT_DOCUMENTS, REFRESH_TOKEN_SECONDS, SCOPE,
  clientFromDocument, hashToken, metadataDocumentUrl, newToken, tokenKind, verifyPkce,
  type ClientDocument, type TokenKind,
} from "./rules";

const TOKENS = "inkcheck_mcp_tokens";
const CLIENTS = "inkcheck_mcp_clients";
/** Two sessions of one app can send the same refresh token at once: that alone does not end the sign-in. */
const REUSE_GRACE_MS = 60_000;

interface TokenRow {
  id: string;
  user_id: string;
  user_email: string;
  kind: TokenKind;
  grant_id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string | null;
  code_challenge: string | null;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AssistantUser {
  id: string;
  email: string;
}

const expired = (r: Pick<TokenRow, "expires_at">) => Date.parse(r.expires_at) <= Date.now();
const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const nowIso = () => new Date().toISOString();

async function findToken(token: string, kind: TokenKind): Promise<TokenRow | null> {
  if (tokenKind(token) !== kind) return null;
  const row = await studioFind<TokenRow>(TOKENS, { token_hash: hashToken(token) });
  return row?.kind === kind ? row : null;
}

/** The person a bearer token acts for, or null when it is not a live access token. */
export async function authenticate(token: string | null): Promise<AssistantUser | null> {
  const row = token ? await findToken(token, "access") : null;
  if (!row || row.revoked_at || expired(row)) return null;
  if (!(await accessFor(row.user_email))) return null;
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 5 * 60_000) {
    await studioUpdate(TOKENS, row.id, { last_used_at: nowIso() }).catch(() => undefined);
  }
  return { id: row.user_id, email: row.user_email };
}

// ------------------------------------------------------------------ clients

export interface McpClient extends ClientDocument {
  created_at: string;
}
interface ClientRow {
  id: string;
  client_id: string;
  client_name: string;
  redirect_uris: string[] | string;
  created_at: string;
}

function fromRow(r: ClientRow): McpClient {
  const uris = typeof r.redirect_uris === "string" ? JSON.parse(r.redirect_uris) : r.redirect_uris;
  return { client_id: r.client_id, client_name: r.client_name, redirect_uris: Array.isArray(uris) ? uris : [], created_at: r.created_at };
}

/** A client that registered itself, or one that names itself by the URL of its metadata document (Claude, Codex, ChatGPT). */
export async function findClient(clientId: string | null | undefined): Promise<McpClient | null> {
  if (!clientId) return null;
  if (metadataDocumentUrl(clientId)) return fetchClientDocument(clientId);
  if (!/^ink_client_[A-Za-z0-9_-]{16,64}$/.test(clientId)) return null;
  const row = await studioFind<ClientRow>(CLIENTS, { client_id: clientId });
  return row ? fromRow(row) : null;
}

/** GET of a small JSON file at an address that someone else chose: public hosts only, no redirects, 5 seconds. */
async function fetchPublicJson(url: string, limit: number): Promise<string> {
  if (!(await isPublicHost(new URL(url).hostname))) throw new Error("The host has no public address.");
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "Inkcheck OAuth" }, redirect: "manual", signal: AbortSignal.timeout(5000) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  if (body.length > limit) throw new Error("The file is too large.");
  return body;
}

const documents = new Map<string, { client: McpClient | null; expires: number }>();

/** The live document; when it can't be read, the copy saved at an earlier approval, then the built-in copy. */
async function fetchClientDocument(url: string): Promise<McpClient | null> {
  const hit = documents.get(url);
  if (hit && hit.expires > Date.now()) return hit.client;
  let client: McpClient | null = null;
  try {
    const doc = clientFromDocument(url, await fetchPublicJson(url, 10_000));
    if (!doc) throw new Error("Not a client document.");
    client = { ...doc, created_at: nowIso() };
  } catch (e) {
    logError("oauth.client_document", e, { url });
    const saved = await studioFind<ClientRow>(CLIENTS, { client_id: url }).catch(() => null);
    const known = KNOWN_CLIENT_DOCUMENTS[url];
    client = saved ? fromRow(saved) : known ? { ...known, created_at: nowIso() } : null;
  }
  if (documents.size > 200) documents.clear();
  documents.set(url, { client, expires: Date.now() + (client ? 60 * 60_000 : 60_000) });
  return client;
}

const keySets = new Map<string, { jwks: { keys?: unknown }; expires: number }>();

/** The public keys a client signs its token requests with (private_key_jwt), from the jwks_uri of its document. */
export async function clientKeys(client: McpClient): Promise<{ keys?: unknown } | null> {
  const uri = client.jwks_uri;
  if (!uri) return null;
  const hit = keySets.get(uri);
  if (hit && hit.expires > Date.now()) return hit.jwks;
  try {
    const jwks = JSON.parse(await fetchPublicJson(uri, 50_000)) as { keys?: unknown } | null;
    if (!jwks || !Array.isArray(jwks.keys)) throw new Error("Not a key set.");
    if (keySets.size > 100) keySets.clear();
    keySets.set(uri, { jwks, expires: Date.now() + 60 * 60_000 });
    return jwks;
  } catch (e) {
    logError("oauth.client_keys", e, { uri });
    return null;
  }
}

/** Keeps a copy of a document client that a person approved, for when its host later refuses to serve it. */
async function rememberClient(c: McpClient): Promise<void> {
  if (!metadataDocumentUrl(c.client_id)) return;
  const values = { client_name: c.client_name, redirect_uris: JSON.stringify(c.redirect_uris) };
  const existing = await studioFind<ClientRow>(CLIENTS, { client_id: c.client_id });
  if (existing) await studioUpdate(CLIENTS, existing.id, values);
  else await studioInsert(CLIENTS, { client_id: c.client_id, ...values });
}

/** Dynamic client registration (RFC 7591). */
export async function registerClient(name: string, redirectUris: string[]): Promise<McpClient> {
  const row = await studioInsert<ClientRow>(CLIENTS, {
    client_id: `ink_client_${crypto.randomBytes(18).toString("base64url")}`,
    client_name: name,
    redirect_uris: JSON.stringify(redirectUris),
  });
  return fromRow(row);
}

// ------------------------------------------------------------------ codes and tokens

/** The single-use code that the consent page hands back to the assistant. */
export async function issueCode(user: AssistantUser, client: McpClient, redirectUri: string, challenge: string): Promise<string> {
  const code = newToken("code");
  await studioInsert(TOKENS, {
    kind: "code", token_hash: hashToken(code), grant_id: crypto.randomUUID(),
    user_id: user.id, user_email: user.email.trim().toLowerCase(),
    client_id: client.client_id, client_name: client.client_name,
    redirect_uri: redirectUri, code_challenge: challenge, expires_at: later(CODE_SECONDS),
  });
  await rememberClient(client).catch((e) => logError("oauth.remember_client", e));
  return code;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}
export type TokenResult = { ok: true; tokens: TokenResponse } | { ok: false; error: "invalid_grant"; description: string };
const refuse = (description: string): TokenResult => ({ ok: false, error: "invalid_grant", description });

async function revokeRows(rows: TokenRow[]) {
  const at = nowIso();
  await Promise.all(rows.filter((r) => !r.revoked_at).map((r) => studioUpdate(TOKENS, r.id, { revoked_at: at })));
}
const grantRows = (grantId: string) => studioList<TokenRow>(TOKENS, { filters: { grant_id: grantId }, order: "created_at.desc", limit: 1000 });

/** Trades a code or a refresh token for a new pair. The unique parent_id lets only one of two racing requests win. */
async function issuePair(from: TokenRow): Promise<TokenResult> {
  const base = { user_id: from.user_id, user_email: from.user_email, grant_id: from.grant_id, client_id: from.client_id, client_name: from.client_name };
  const refresh = newToken("refresh");
  const access = newToken("access");
  try {
    await studioInsert(TOKENS, { ...base, kind: "refresh", token_hash: hashToken(refresh), parent_id: from.id, expires_at: later(REFRESH_TOKEN_SECONDS) });
  } catch (e) {
    if (e instanceof StudioError && (e.status === 409 || e.status === 422)) return refuse("This code or token was already used.");
    throw e;
  }
  await studioUpdate(TOKENS, from.id, { revoked_at: nowIso() });
  await studioInsert(TOKENS, { ...base, kind: "access", token_hash: hashToken(access), expires_at: later(ACCESS_TOKEN_SECONDS) });
  return { ok: true, tokens: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_SECONDS, refresh_token: refresh, scope: `${SCOPE} offline_access` } };
}

export async function exchangeCode(i: { code: string; clientId: string; redirectUri: string; verifier: string }): Promise<TokenResult> {
  const row = await findToken(i.code, "code");
  if (!row) return refuse("Unknown authorization code.");
  if (row.revoked_at) {
    await revokeRows(await grantRows(row.grant_id)); // used twice: it may be stolen, so the whole sign-in ends
    return refuse("The authorization code was already used.");
  }
  if (expired(row)) return refuse("The authorization code expired.");
  if (row.client_id !== i.clientId) return refuse("The code was issued to another client.");
  if (row.redirect_uri !== i.redirectUri) return refuse("redirect_uri does not match.");
  if (!row.code_challenge || !verifyPkce(i.verifier, row.code_challenge)) return refuse("PKCE verification failed.");
  if (!(await accessFor(row.user_email))) return refuse("This account no longer has access to Inkcheck.");
  return issuePair(row);
}

export async function refreshTokens(i: { refreshToken: string; clientId: string }): Promise<TokenResult> {
  const row = await findToken(i.refreshToken, "refresh");
  if (!row) return refuse("Unknown refresh token.");
  if (row.client_id !== i.clientId) return refuse("The token was issued to another client.");
  if (row.revoked_at) {
    if (Date.now() - Date.parse(row.revoked_at) > REUSE_GRACE_MS) await revokeRows(await grantRows(row.grant_id));
    return refuse("The refresh token was already used or revoked.");
  }
  if (expired(row)) return refuse("The refresh token expired.");
  if (!(await accessFor(row.user_email))) {
    await revokeRows(await grantRows(row.grant_id));
    return refuse("This account no longer has access to Inkcheck.");
  }
  const result = await issuePair(row);
  if (result.ok) {
    // Expired tokens of this sign-in are of no use to anyone.
    await grantRows(row.grant_id)
      .then((rows) => Promise.all(rows.filter(expired).slice(0, 20).map((r) => studioDelete(TOKENS, r.id))))
      .catch((e) => logError("oauth.prune", e));
  }
  return result;
}

/** RFC 7009: the client signs out. Ends the whole sign-in. */
export async function revokeToken(token: string): Promise<void> {
  const row = (await findToken(token, "refresh")) ?? (await findToken(token, "access"));
  if (row) await revokeRows(await grantRows(row.grant_id));
}

// ------------------------------------------------------------------ the Connections page

export interface Connection {
  grantId: string;
  name: string;
  /** where the client's document lives, when it has one */
  host: string | null;
  connectedAt: string;
  lastUsedAt: string | null;
}

/** The person's live connections, newest first. Never holds a token or a hash. */
export async function listConnections(userId: string): Promise<Connection[]> {
  const rows = await studioList<TokenRow>(TOKENS, { filters: { user_id: userId }, order: "created_at.desc", limit: 1000 });
  const grants = new Map<string, TokenRow[]>();
  for (const r of rows) grants.set(r.grant_id, [...(grants.get(r.grant_id) ?? []), r]);
  const out: Connection[] = [];
  for (const [grantId, list] of grants) {
    const live = list.find((r) => r.kind === "refresh" && !r.revoked_at && !expired(r));
    if (!live) continue;
    out.push({
      grantId,
      name: live.client_name,
      host: metadataDocumentUrl(live.client_id) ? new URL(live.client_id).host : null,
      connectedAt: list[list.length - 1].created_at,
      lastUsedAt: list.map((r) => r.last_used_at).filter((v): v is string => Boolean(v)).sort().at(-1) ?? null,
    });
  }
  return out.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
}

export async function revokeConnection(userId: string, grantId: string): Promise<void> {
  await revokeRows((await grantRows(grantId)).filter((r) => r.user_id === userId));
}
