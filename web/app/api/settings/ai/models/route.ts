// The OpenCode Go chat models the engine can call (public list from opencode.ai, cached 10 minutes).
import { userFrom, unauthorized } from "@/lib/auth/user";
import { goModels } from "@/lib/llm/settings";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!userFrom(req)) return unauthorized();
  try {
    return Response.json({ models: await goModels() });
  } catch (e) {
    return Response.json(
      { error: { code: "models_unavailable", message: e instanceof Error ? e.message : "Could not load the model list." } },
      { status: 502 },
    );
  }
}
