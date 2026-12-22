// Deploro Studio API (the project's tables over REST) with the project token. Server only: the token reads and
// writes every table. Middleware loads it too (for the invite list), so it uses nothing Node-only.

function base() {
  const url = process.env.DEPLORO_API_URL?.trim();
  if (!url) throw new Error("Missing required environment variable DEPLORO_API_URL");
  return url.replace(/\/+$/, "");
}

function headers(): HeadersInit {
  const token = process.env.DEPLORO_API_TOKEN?.trim();
  if (!token) throw new Error("Missing required environment variable DEPLORO_API_TOKEN");
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

export class StudioError extends Error {
  constructor(message: string, public status: number, public body?: string) {
    super(message);
    this.name = "StudioError";
  }
}

// A plain filter value that starts with an operator prefix (`neq.`, `in.(`...) would be read as that operator:
// values here can come from people (emails), so they always go as explicit equality.
const OPERATOR_PREFIX = /^(eq|neq|gt|gte|lt|lte|like|ilike|is|in)\./i;

/** A plain value means equality. Any other operator is named by the code, never by the value. */
export type StudioFilter = string | { op: "lt" | "gte"; value: string };

function filterParam(v: StudioFilter): string {
  if (typeof v !== "string") return `${v.op}.${v.value}`;
  return OPERATOR_PREFIX.test(v) ? `eq.${v}` : v;
}

function tableUrl(table: string, opts: { filters?: Record<string, StudioFilter>; limit?: number; order?: string } = {}) {
  const url = new URL(`${base()}/${table}`);
  for (const [k, v] of Object.entries(opts.filters ?? {})) url.searchParams.set(`filter[${k}]`, filterParam(v));
  if (opts.limit) url.searchParams.set("limit", String(opts.limit));
  if (opts.order) url.searchParams.set("order", opts.order);
  return url;
}

async function ok(res: Response, action: string) {
  if (res.ok) return;
  const body = await res.text().catch(() => "");
  throw new StudioError(`${action} failed (HTTP ${res.status})`, res.status, body.slice(0, 500));
}

function unwrap<T>(body: unknown): T {
  return (body && typeof body === "object" && "row" in body ? (body as { row: T }).row : body) as T;
}

export async function studioList<T>(table: string, opts: Parameters<typeof tableUrl>[1] = {}): Promise<T[]> {
  const res = await fetch(tableUrl(table, opts), { headers: headers(), cache: "no-store" });
  await ok(res, `Read ${table}`);
  const body = (await res.json()) as { rows?: T[] } | T[];
  return Array.isArray(body) ? body : body.rows ?? [];
}

export async function studioFind<T>(table: string, filters: Record<string, StudioFilter>): Promise<T | null> {
  return (await studioList<T>(table, { filters, limit: 1 }))[0] ?? null;
}

export async function studioGet<T>(table: string, id: string): Promise<T | null> {
  const res = await fetch(`${base()}/${table}/${encodeURIComponent(id)}`, { headers: headers(), cache: "no-store" });
  if (res.status === 404) return null;
  await ok(res, `Read ${table}`);
  return unwrap<T>(await res.json());
}

export async function studioInsert<T>(table: string, values: Record<string, unknown>): Promise<T> {
  const res = await fetch(tableUrl(table), { method: "POST", headers: headers(), body: JSON.stringify(values) });
  await ok(res, `Insert ${table}`);
  return unwrap<T>(await res.json());
}

export async function studioUpdate<T>(table: string, id: string, values: Record<string, unknown>): Promise<T | null> {
  const res = await fetch(`${base()}/${table}/${encodeURIComponent(id)}`, { method: "PATCH", headers: headers(), body: JSON.stringify(values) });
  if (res.status === 404) return null;
  await ok(res, `Update ${table}`);
  return unwrap<T>(await res.json());
}

/** Update the row with this primary key, or insert it when there is none. */
export async function studioUpsert<T>(table: string, pkColumn: string, id: string, values: Record<string, unknown>): Promise<T> {
  const updated = await studioUpdate<T>(table, id, values);
  if (updated) return updated;
  try {
    return await studioInsert<T>(table, { [pkColumn]: id, ...values });
  } catch (e) {
    // Another request inserted it first: update that row.
    if (e instanceof StudioError && e.status === 409) {
      const again = await studioUpdate<T>(table, id, values);
      if (again) return again;
    }
    throw e;
  }
}

export async function studioDelete(table: string, id: string): Promise<void> {
  const res = await fetch(`${base()}/${table}/${encodeURIComponent(id)}`, { method: "DELETE", headers: headers() });
  if (res.status === 404) return;
  await ok(res, `Delete ${table}`);
}
