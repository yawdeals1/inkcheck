import crypto from 'crypto'

// Pure rules for Inkcheck's MCP server (/mcp) and the OAuth server that signs AI assistants in: credential formats,
// PKCE, redirect URIs, client documents and protocol negotiation. Adapted from PX Rank's lib/mcp-rules.ts.
// Only Node's crypto, so `node --test` loads the real code.

/** Credential prefixes, so a leaked token is recognizable (and scannable) as Inkcheck's. */
export const TOKEN_PREFIX = {
  access: 'ink_at_',
  refresh: 'ink_rt_',
  code: 'ink_code_',
} as const
export type TokenKind = keyof typeof TOKEN_PREFIX

export const ACCESS_TOKEN_SECONDS = 60 * 60
export const REFRESH_TOKEN_SECONDS = 60 * 60 * 24 * 30
export const CODE_SECONDS = 60 * 5
/** The one permission: run Inkcheck's checks and read the person's own scan history. */
export const SCOPE = 'inkcheck'
/** ChatGPT asks for offline_access to get a refresh token. */
export const SCOPES_SUPPORTED = [SCOPE, 'offline_access']

export function newToken(kind: TokenKind): string {
  return TOKEN_PREFIX[kind] + crypto.randomBytes(32).toString('base64url')
}

/** Credentials are stored only as this hash. */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

/** The credential kind a presented token claims by its prefix, or null. */
export function tokenKind(token: string): TokenKind | null {
  for (const [kind, prefix] of Object.entries(TOKEN_PREFIX)) {
    if (token.startsWith(prefix) && token.length > prefix.length + 20) return kind as TokenKind
  }
  return null
}

/** The token in an `Authorization: Bearer …` header. */
export function bearerToken(header: string | null | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
  return match ? match[1] : null
}

/** PKCE S256: base64url(SHA-256(verifier)) must equal the challenge sent with the authorization request. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  // RFC 7636: 43 to 128 unreserved characters.
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const computed = crypto.createHash('sha256').update(verifier).digest('base64url')
  return sameText(computed, challenge)
}

/** Constant-time string comparison, so a wrong guess takes as long as a right one. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return difference === 0
}

export function validChallenge(challenge: string | null | undefined): boolean {
  return typeof challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(challenge)
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:', 'ftp:', 'ws:', 'wss:'])

/**
 * A redirect URI a client may register: https, http to the loopback address
 * (desktop clients), or a private app scheme such as `cursor://` (RFC 8252).
 * No fragments, no credentials.
 */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.hash || url.username || url.password || BLOCKED_SCHEMES.has(url.protocol)) return false
  if (url.protocol === 'https:') return Boolean(url.hostname)
  if (url.protocol === 'http:') return LOOPBACK.test(url.hostname)
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol)
}

/** Exact match against the registered list, as OAuth 2.1 requires; loopback URIs may use any port (RFC 8252 §7.3). */
export function redirectAllowed(uri: string, registered: readonly string[]): boolean {
  if (registered.includes(uri)) return true
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' || !LOOPBACK.test(url.hostname)) return false
  return registered.some((entry) => {
    try {
      const known = new URL(entry)
      return known.protocol === 'http:' && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search
    } catch {
      return false
    }
  })
}

/** Where to send the browser back with a code or an error (RFC 6749 §4.1.2, RFC 9207 `iss`). */
export function redirectWith(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri)
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value)
  return url.toString()
}

/**
 * A client id that is the URL of the client's metadata document (Client ID
 * Metadata Documents): https, a public host name (no IP address, no port), a
 * path, nothing else.
 */
export function metadataDocumentUrl(value: string): boolean {
  if (value.length > 300 || !value.startsWith('https://')) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
    && url.pathname.length > 1 && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !/^\d+(\.\d+){3}$/.test(url.hostname)
    && url.hostname !== 'localhost' && !url.hostname.endsWith('.localhost')
}

/** A client as its metadata document describes it. */
export interface ClientDocument {
  client_id: string
  client_name: string
  redirect_uris: string[]
  /** Where the client publishes the keys it signs token requests with (private_key_jwt), e.g. ChatGPT. */
  jwks_uri?: string
}

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'

function base64urlJson(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/** The client a signed client assertion (RFC 7523) claims to be, before its signature is checked. */
export function assertionClientId(assertion: string): string | null {
  const parts = assertion.split('.')
  if (parts.length !== 3 || assertion.length > 8000) return null
  const payload = base64urlJson(parts[1])
  return payload && typeof payload.sub === 'string' && payload.iss === payload.sub ? payload.sub : null
}

/**
 * Checks a private_key_jwt client assertion: an RS256 JWT signed by one of
 * the client's published keys, issued by and about the client, meant for
 * this token endpoint (`audiences`), and not expired. Returns the client id,
 * or null when any check fails.
 */
export async function verifyClientAssertion(
  assertion: string,
  clientId: string,
  jwks: { keys?: unknown },
  audiences: readonly string[],
  now = Date.now()
): Promise<string | null> {
  const parts = assertion.split('.')
  if (parts.length !== 3 || assertion.length > 8000) return null
  const header = base64urlJson(parts[0])
  const payload = base64urlJson(parts[1])
  if (!header || !payload || header.alg !== 'RS256') return null
  if (payload.iss !== clientId || payload.sub !== clientId) return null
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!aud.some((value) => typeof value === 'string' && audiences.includes(value))) return null
  // A minute of clock skew either way; an assertion is meant to live minutes, not days.
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < now - 60_000 || payload.exp * 1000 > now + 24 * 3_600_000) return null
  if (typeof payload.iat === 'number' && payload.iat * 1000 > now + 60_000) return null

  const keys = (Array.isArray(jwks.keys) ? jwks.keys : []).filter((key): key is JsonWebKey & { kid?: string; use?: string } =>
    Boolean(key) && typeof key === 'object' && (key as JsonWebKey).kty === 'RSA'
    && ((key as { use?: string }).use === undefined || (key as { use?: string }).use === 'sig')
    && (header.kid === undefined || (key as { kid?: string }).kid === header.kid))
  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  const signature = Buffer.from(parts[2], 'base64url')
  for (const key of keys) {
    try {
      const imported = await crypto.webcrypto.subtle.importKey('jwk', { kty: 'RSA', n: key.n, e: key.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
      if (await crypto.webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', imported, signature, data)) return clientId
    } catch {
      // A malformed key just doesn't match.
    }
  }
  return null
}

/**
 * The client a fetched metadata document describes, or null when it isn't
 * one: it must be JSON naming its own URL as client_id, with one to ten
 * acceptable redirect URIs. Other fields (grant types, logo) are ignored.
 */
export function clientFromDocument(url: string, body: string): ClientDocument | null {
  if (!body || body.length > 10_000) return null
  let document: Record<string, unknown>
  try {
    const parsed = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    document = parsed
  } catch {
    return null
  }
  const uris = Array.isArray(document.redirect_uris) ? document.redirect_uris : []
  if (document.client_id !== url || uris.length === 0 || uris.length > 10 || !uris.every(validRedirectUri)) return null
  const jwks = typeof document.jwks_uri === 'string' && metadataDocumentUrl(document.jwks_uri) ? document.jwks_uri : undefined
  return { client_id: url, client_name: cleanClientName(document.client_name), redirect_uris: uris as string[], ...(jwks ? { jwks_uri: jwks } : {}) }
}

/**
 * The published client documents of Claude, Claude Code and Codex (checked
 * 2026-12-22). claude.ai's bot protection can refuse fetches from cloud IP
 * ranges, Cloudflare Workers included, so these are used when the live fetch
 * fails and no copy is saved yet. The live document still wins when it loads.
 */
export const KNOWN_CLIENT_DOCUMENTS: Record<string, ClientDocument> = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': {
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    client_name: 'Claude',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  },
  'https://claude.ai/oauth/claude-code-client-metadata': {
    client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
    client_name: 'Claude Code',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  },
  'https://chatgpt.com/oauth/codex/client.json': {
    client_id: 'https://chatgpt.com/oauth/codex/client.json',
    client_name: 'Codex',
    redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
  },
}

/** A client's name as shown on the consent screen: printable, trimmed, at most 100 characters. */
export function cleanClientName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : ''
  return name || 'AI assistant'
}

// --- MCP protocol ---------------------------------------------------------

/** Newest first. A client asking for one of these gets it; anything else gets the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const

export function negotiateVersion(requested: unknown): string {
  return typeof requested === 'string' && (PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : PROTOCOL_VERSIONS[0]
}

export interface RpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const

export function isRpcRequest(value: unknown): value is RpcRequest {
  if (!value || typeof value !== 'object') return false
  const message = value as Record<string, unknown>
  return message.jsonrpc === '2.0' && typeof message.method === 'string'
    && (message.params === undefined || (typeof message.params === 'object' && message.params !== null && !Array.isArray(message.params)))
}

export function rpcResult(id: RpcRequest['id'], result: unknown) {
  return { jsonrpc: '2.0' as const, id: id ?? null, result }
}

export function rpcError(id: RpcRequest['id'] | undefined, code: number, message: string) {
  return { jsonrpc: '2.0' as const, id: id ?? null, error: { code, message } }
}

