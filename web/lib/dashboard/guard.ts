// Dashboard routes (server only): the signed-in person (set by middleware.ts), and the store calls inside that
// person's scope (lib/dashboard/scope.ts). Two people never share a document.
import { userFrom, unauthorized } from "@/lib/auth/user";
import { dashboardScope } from "./scope";

export async function withDashboardUser(req: Request, fn: () => Promise<Response>): Promise<Response> {
  const user = userFrom(req);
  if (!user) return unauthorized();
  try {
    return await dashboardScope.run(user.id, fn);
  } catch (e) {
    return Response.json(
      { error: { code: "store_unavailable", message: e instanceof Error ? e.message : "The scan store did not answer." } },
      { status: 503 },
    );
  }
}
