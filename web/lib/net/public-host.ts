
import { isPrivateAddress } from './ip-ranges'

// Host-name rules (`normalizeAuditStart`, `metadataDocumentUrl`) refuse IP
// literals and localhost, but a public name can still resolve to a private
// address (`127.0.0.1.nip.io`, a rebinding domain). Before Inkcheck fetches a
// page someone else chose, the name is resolved over DNS-over-HTTPS and every
// A / AAAA answer must be a public address. A lookup that fails refuses the
// fetch: a crawl that can't check a host doesn't request it.

const RESOLVERS = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve']
const LOOKUP_TIMEOUT_MS = 4_000
const MEMO_MS = 5 * 60_000
const memo = new Map<string, { ok: boolean; expires: number }>()

interface DohAnswer {
  Status?: number
  Answer?: { type: number; data: string }[]
}

async function lookup(host: string, type: 'A' | 'AAAA'): Promise<string[] | null> {
  for (const resolver of RESOLVERS) {
    try {
      const res = await fetch(`${resolver}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      })
      if (!res.ok) continue
      const body = (await res.json()) as DohAnswer
      // NOERROR or NXDOMAIN are answers; anything else (SERVFAIL…) tries the next resolver.
      if (body.Status !== 0 && body.Status !== 3) continue
      // Type 1 = A, 28 = AAAA; CNAME hops (type 5) are followed by the resolver itself.
      const wanted = type === 'A' ? 1 : 28
      return (body.Answer ?? []).filter((answer) => answer.type === wanted).map((answer) => answer.data)
    } catch {
      // Next resolver.
    }
  }
  return null
}

/** True when `host` resolves, and only to public addresses. */
export async function isPublicHost(host: string): Promise<boolean> {
  const name = host.toLowerCase().replace(/\.$/, '')
  const remembered = memo.get(name)
  if (remembered && remembered.expires > Date.now()) return remembered.ok
  const [v4, v6] = await Promise.all([lookup(name, 'A'), lookup(name, 'AAAA')])
  const addresses = [...(v4 ?? []), ...(v6 ?? [])]
  const ok = v4 !== null && v6 !== null && addresses.length > 0 && !addresses.some(isPrivateAddress)
  if (memo.size > 1000) memo.clear()
  memo.set(name, { ok, expires: Date.now() + MEMO_MS })
  return ok
}
