// Says which sign-in protects /mcp (RFC 9728). The 401 answer of /mcp points here.
import { json, preflight, protectedResource, publicOrigin } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => json(protectedResource(publicOrigin(req.headers)));
export const OPTIONS = preflight;
