// POST /api/labels/share: Inkcheck sent shared results to its public labels table on publik. Inkcheck keeps nothing.
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  return new Response(null, { status: 204 });
}
