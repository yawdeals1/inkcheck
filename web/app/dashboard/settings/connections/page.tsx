import { headers } from "next/headers";
import { ConnectionsSettings } from "@/components/dashboard/settings-connections";
import { requireUser } from "@/lib/auth/user";
import { publicOrigin } from "@/lib/mcp/http";
import { listConnections, type Connection } from "@/lib/mcp/oauth";

export const metadata = { title: "Connections" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await requireUser();
  const url = `${publicOrigin(await headers())}/mcp`;
  const connections: Connection[] | null = await listConnections(user.id).catch(() => null);
  return <ConnectionsSettings url={url} connections={connections} />;
}
