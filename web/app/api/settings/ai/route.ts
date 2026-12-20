// GET/PUT the signed-in person's OpenCode Go settings. The key goes in, never out (only its last 4 characters).
import { userFrom, unauthorized } from "@/lib/auth/user";
import { publicSettings, saveSettings } from "@/lib/llm/settings";

export const dynamic = "force-dynamic";

const fail = (status: number, message: string) => Response.json({ error: { code: "settings_error", message } }, { status });

export async function GET(req: Request) {
  const user = userFrom(req);
  if (!user) return unauthorized();
  try {
    return Response.json({ settings: await publicSettings(user.id), role: user.role }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return fail(503, e instanceof Error ? e.message : "Could not read the settings.");
  }
}

export async function PUT(req: Request) {
  const user = userFrom(req);
  if (!user) return unauthorized();
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return fail(400, "The body must be JSON.");
  try {
    const settings = await saveSettings(user, {
      apiKey: typeof b.apiKey === "string" ? b.apiKey : undefined,
      clearKey: b.clearKey === true,
      model: typeof b.model === "string" || b.model === null ? (b.model as string | null) : undefined,
      shareWithMembers: typeof b.shareWithMembers === "boolean" ? b.shareWithMembers : undefined,
    });
    return Response.json({ settings, role: user.role });
  } catch (e) {
    return fail(400, e instanceof Error ? e.message : "Could not save the settings.");
  }
}
