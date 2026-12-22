// Which IP addresses a server-side fetch must never reach: loopback, private
// networks, link-local (cloud metadata at 169.254.169.254), carrier-grade NAT,
// multicast, reserved and documentation ranges, and their IPv6 counterparts.
// Pure, no imports, so `node --test` loads it directly.

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function v4Blocked(a: number, b: number): boolean {
  return a === 0 // "this" network
    || a === 10 // private
    || a === 127 // loopback
    || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    || (a === 169 && b === 254) // link-local, cloud metadata
    || (a === 172 && b >= 16 && b <= 31) // private
    || (a === 192 && b === 168) // private
    || (a === 192 && b === 0) // IETF protocol assignments, documentation
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51) // documentation
    || (a === 203 && b === 0) // documentation
    || a >= 224 // multicast, reserved, broadcast
}

function blockedV4(address: string): boolean | null {
  const match = IPV4.exec(address)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  if (parts.some((part) => part > 255)) return true
  return v4Blocked(parts[0], parts[1])
}

/**
 * True when `address` (an IPv4 or IPv6 literal, as DNS returns it) is not a
 * public unicast address. Anything that doesn't parse counts as blocked.
 */
export function isPrivateAddress(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const v4 = blockedV4(value)
  if (v4 !== null) return v4
  if (!value.includes(':') || !/^[0-9a-f:.]+$/.test(value)) return true

  // IPv4-mapped or -compatible (::ffff:10.0.0.1, ::10.0.0.1): judge the IPv4 part.
  const embedded = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value)
  if (embedded) return blockedV4(embedded[1]) ?? true

  const halves = value.split('::')
  if (halves.length > 2) return true
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return true
  const groups = [...head, ...Array(missing).fill('0'), ...tail].map((group) => parseInt(group || '0', 16))
  if (groups.length !== 8 || groups.some((group) => !Number.isFinite(group) || group > 0xffff)) return true

  const [first] = groups
  if (groups.every((group) => group === 0)) return true // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true // ::1
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) return true // mapped, odd spelling
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true // multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true // documentation
  if (first === 0x0064 && groups[1] === 0xff9b) return true // NAT64, maps to IPv4
  if (first === 0x2002) return true // 6to4, embeds an IPv4 address
  return false
}
