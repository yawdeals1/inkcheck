import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import {
  KNOWN_CLIENT_DOCUMENTS, assertionClientId, bearerToken, cleanClientName, clientFromDocument, hashToken, isRpcRequest, metadataDocumentUrl,
  negotiateVersion, newToken, redirectAllowed, redirectWith, tokenKind, validChallenge, validRedirectUri, verifyClientAssertion, verifyPkce,
} from '../lib/mcp/rules.ts'

test('tokens carry their kind in a prefix and are stored only as a hash', () => {
  const token = newToken('refresh')
  assert.match(token, /^ink_rt_[A-Za-z0-9_-]{43}$/)
  assert.equal(tokenKind(token), 'refresh')
  assert.equal(tokenKind(newToken('access')), 'access')
  assert.equal(tokenKind('ink_rt_short'), null)
  assert.equal(tokenKind('ghp_whatever'), null)
  assert.equal(hashToken(token).length, 64)
  assert.notEqual(hashToken(token), hashToken(newToken('refresh')))
})

test('bearer tokens come only from a well-formed header', () => {
  assert.equal(bearerToken('Bearer abc'), 'abc')
  assert.equal(bearerToken('bearer   abc '), 'abc')
  assert.equal(bearerToken('Basic abc'), null)
  assert.equal(bearerToken('Bearer a b'), null)
  assert.equal(bearerToken(null), null)
})

test('PKCE accepts only the verifier that produced the S256 challenge', () => {
  const verifier = crypto.randomBytes(40).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  assert.equal(validChallenge(challenge), true)
  assert.equal(verifyPkce(verifier, challenge), true)
  assert.equal(verifyPkce(verifier + 'x', challenge), false)
  assert.equal(verifyPkce('short', challenge), false)
  assert.equal(validChallenge('plain-text'), false)
})

test('redirect URIs: https, loopback http, or an app scheme; never script or data schemes', () => {
  assert.equal(validRedirectUri('https://claude.ai/api/mcp/auth_callback'), true)
  assert.equal(validRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect'), true)
  assert.equal(validRedirectUri('http://localhost:6274/oauth/callback'), true)
  assert.equal(validRedirectUri('http://127.0.0.1:33418/callback'), true)
  assert.equal(validRedirectUri('cursor://anysphere.cursor-retrieval/oauth/callback'), true)
  assert.equal(validRedirectUri('http://evil.example/callback'), false)
  assert.equal(validRedirectUri('javascript:alert(1)'), false)
  assert.equal(validRedirectUri('data:text/html,hi'), false)
  assert.equal(validRedirectUri('https://x.com/cb#frag'), false)
  assert.equal(validRedirectUri('https://user:pw@x.com/cb'), false)
  assert.equal(validRedirectUri(42), false)
})

test('redirects must match a registered URI exactly, except a loopback port', () => {
  const registered = ['https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1:1234/callback']
  assert.equal(redirectAllowed('https://claude.ai/api/mcp/auth_callback', registered), true)
  assert.equal(redirectAllowed('https://claude.ai/api/mcp/auth_callback/', registered), false)
  assert.equal(redirectAllowed('http://127.0.0.1:5555/callback', registered), true)
  assert.equal(redirectAllowed('http://127.0.0.1:5555/other', registered), false)
  assert.equal(redirectAllowed('http://localhost:1234/callback', registered), false)
  assert.equal(redirectWith('https://a.com/cb?x=1', { code: 'c', state: undefined }), 'https://a.com/cb?x=1&code=c')
})

test('client names are cleaned for the consent screen', () => {
  assert.equal(cleanClientName('  Claude\n\u0007 '), 'Claude')
  assert.equal(cleanClientName(''), 'AI assistant')
  assert.equal(cleanClientName('x'.repeat(300)).length, 100)
})

test('protocol versions negotiate to a supported one', () => {
  assert.equal(negotiateVersion('2025-06-18'), '2025-06-18')
  assert.equal(negotiateVersion('1999-01-01'), '2025-11-25')
  assert.equal(negotiateVersion(undefined), '2025-11-25')
})

test('JSON-RPC requests are recognized by shape', () => {
  assert.equal(isRpcRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), true)
  assert.equal(isRpcRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }), true)
  assert.equal(isRpcRequest({ jsonrpc: '1.0', method: 'x' }), false)
  assert.equal(isRpcRequest({ jsonrpc: '2.0', method: 'x', params: [] }), false)
})

test('client ids that are metadata document URLs must be plain https on a public host', () => {
  assert.equal(metadataDocumentUrl('https://claude.ai/oauth/mcp-oauth-client-metadata'), true)
  assert.equal(metadataDocumentUrl('https://claude.ai/'), false)
  assert.equal(metadataDocumentUrl('http://claude.ai/client'), false)
  assert.equal(metadataDocumentUrl('https://10.0.0.1/client'), false)
  assert.equal(metadataDocumentUrl('https://localhost/client'), false)
  assert.equal(metadataDocumentUrl('https://example.com:8443/client'), false)
  assert.equal(metadataDocumentUrl('ink_client_abc'), false)
})

// Exactly what claude.ai serves (fetched 2026-10-08).
const CLAUDE_DOCUMENT = '{"client_id":"https://claude.ai/oauth/mcp-oauth-client-metadata","client_name":"Claude","client_uri":"https://claude.ai","redirect_uris":["https://claude.ai/api/mcp/auth_callback"],"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],"response_types":["code"],"token_endpoint_auth_method":"none"}'

test('the published Claude client document is accepted, extra grant types and all', () => {
  const url = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
  assert.equal(metadataDocumentUrl(url), true)
  assert.deepEqual(clientFromDocument(url, CLAUDE_DOCUMENT), { client_id: url, client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })
  assert.deepEqual(clientFromDocument(url, CLAUDE_DOCUMENT), KNOWN_CLIENT_DOCUMENTS[url])
})

test('a client document must name its own URL and list acceptable redirect URIs', () => {
  const url = 'https://app.example/client.json'
  assert.equal(clientFromDocument(url, CLAUDE_DOCUMENT), null)
  assert.equal(clientFromDocument(url, JSON.stringify({ client_id: url, redirect_uris: ['javascript:x'] })), null)
  assert.equal(clientFromDocument(url, JSON.stringify({ client_id: url, redirect_uris: [] })), null)
  assert.equal(clientFromDocument(url, '<html>Just a moment...</html>'), null)
  assert.equal(clientFromDocument(url, JSON.stringify({ client_id: url, redirect_uris: ['https://app.example/cb'] })).client_name, 'AI assistant')
})

test('every built-in client document is valid and keyed by its own URL', () => {
  for (const [url, document] of Object.entries(KNOWN_CLIENT_DOCUMENTS)) {
    assert.equal(document.client_id, url)
    assert.equal(metadataDocumentUrl(url), true)
    assert.ok(document.redirect_uris.every(validRedirectUri), url)
  }
  // Claude Code listens on a random local port.
  assert.equal(redirectAllowed('http://localhost:53682/callback', KNOWN_CLIENT_DOCUMENTS['https://claude.ai/oauth/claude-code-client-metadata'].redirect_uris), true)
})

test('a client document keeps its jwks_uri only when it is a plain https URL', () => {
  const url = 'https://chatgpt.com/oauth/abc/client.json'
  const body = (jwks) => JSON.stringify({ client_id: url, client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector/oauth/abc'], token_endpoint_auth_method: 'private_key_jwt', jwks_uri: jwks })
  assert.equal(clientFromDocument(url, body('https://chatgpt.com/oauth/jwks.json')).jwks_uri, 'https://chatgpt.com/oauth/jwks.json')
  assert.equal(clientFromDocument(url, body('http://10.0.0.1/keys')).jwks_uri, undefined)
})

// A private_key_jwt client: its own key pair, as ChatGPT publishes in jwks.json.
const CLIENT = 'https://chatgpt.com/oauth/abc/client.json'
const TOKEN_URL = 'https://inkcheck.example/api/oauth/token'
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] }
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function sign(claims, { header = { alg: 'RS256', kid: 'k1' }, key = privateKey } = {}) {
  const input = `${part(header)}.${part(claims)}`
  return `${input}.${crypto.sign('sha256', Buffer.from(input), key).toString('base64url')}`
}
const now = Date.parse('2026-10-09T00:00:00Z')
const valid = { iss: CLIENT, sub: CLIENT, aud: TOKEN_URL, exp: now / 1000 + 300, iat: now / 1000, jti: 'x' }

test('a signed client assertion names its client and verifies against the published key', async () => {
  const assertion = sign(valid)
  assert.equal(assertionClientId(assertion), CLIENT)
  assert.equal(await verifyClientAssertion(assertion, CLIENT, jwks, [TOKEN_URL], now), CLIENT)
  // aud may be a list
  assert.equal(await verifyClientAssertion(sign({ ...valid, aud: ['x', TOKEN_URL] }), CLIENT, jwks, [TOKEN_URL], now), CLIENT)
})

test('client assertions are refused when anything is off', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  const refused = async (assertion, keys = jwks) => assert.equal(await verifyClientAssertion(assertion, CLIENT, keys, [TOKEN_URL], now), null)
  await refused(sign(valid, { key: other }))
  await refused(sign({ ...valid, aud: 'https://elsewhere.example/token' }))
  await refused(sign({ ...valid, exp: now / 1000 - 600 }))
  await refused(sign({ ...valid, sub: 'https://evil.example/client.json' }))
  await refused(sign(valid, { header: { alg: 'none', kid: 'k1' } }))
  await refused(sign(valid, { header: { alg: 'RS256', kid: 'other' } }))
  await refused(sign(valid), { keys: [] })
  await refused('not.a.jwt')
  assert.equal(assertionClientId('garbage'), null)
})
