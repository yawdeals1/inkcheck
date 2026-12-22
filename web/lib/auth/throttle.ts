// Attempt limits for public routes. The counts are rows of inkcheck_attempts, so every Worker isolate sees the same
// numbers. Every attempt counts, also a refused one. Adapted from PX Rank's lib/throttle.ts.
import { studioDelete, studioInsert, studioList } from "./studio";

const TABLE = "inkcheck_attempts";
const DAY = 24 * 60 * 60_000;

/** The caller's IP as Cloudflare reports it (a client can't set this header through Cloudflare). */
export const clientIp = (h: Headers) => h.get("cf-connecting-ip")?.trim() || "unknown";

async function prune() {
  if (Math.random() > 0.05) return;
  const old = await studioList<{ id: string }>(TABLE, { filters: { at: { op: "lt", value: new Date(Date.now() - DAY).toISOString() } }, limit: 100 });
  await Promise.all(old.map((r) => studioDelete(TABLE, r.id).catch(() => undefined)));
}

/** Records one attempt. True when this key already had `max` attempts in the window. */
export async function overLimit(kind: string, subject: string, max: number, windowMs: number): Promise<boolean> {
  const key = `${kind}:${subject.toLowerCase().slice(0, 320)}`;
  const recent = await studioList<{ id: string }>(TABLE, { filters: { key, at: { op: "gte", value: new Date(Date.now() - windowMs).toISOString() } }, limit: max });
  await studioInsert(TABLE, { key });
  await prune().catch(() => undefined);
  return recent.length >= max;
}
