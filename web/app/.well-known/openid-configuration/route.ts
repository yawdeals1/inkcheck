// Where AI assistants register, send a person to sign in, and get tokens (RFC 8414).
import { authorizationServer, json, preflight, publicOrigin } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => json(authorizationServer(publicOrigin(req.headers)));
export const OPTIONS = preflight;
