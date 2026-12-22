// Inkcheck's MCP server (Streamable HTTP, no sessions, JSON answers) for Claude, Claude Code, ChatGPT, Codex and other
// MCP clients. A caller needs an access token from Inkcheck's own sign-in (/oauth/authorize). See docs/MCP.md.
import { json, empty, logError, preflight, publicOrigin, readBody } from "@/lib/mcp/http";
import { ToolError } from "@/lib/mcp/jobs";
import { authenticate, type AssistantUser } from "@/lib/mcp/oauth";
import { RPC, bearerToken, isRpcRequest, negotiateVersion, rpcError, rpcResult, type RpcRequest } from "@/lib/mcp/rules";
import { callTool } from "@/lib/mcp/run";
import { INSTRUCTIONS, TOOLS, argumentProblem } from "@/lib/mcp/tools";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 90;

/** 60,000 characters, also when a client escapes each one as \uXXXX, and the envelope. */
const MAX_BODY = 512 * 1024;

async function handle(user: AssistantUser, origin: string, m: RpcRequest) {
  const params = m.params ?? {};
  switch (m.method) {
    case "initialize":
      return rpcResult(m.id, {
        protocolVersion: negotiateVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "inkcheck", title: "Inkcheck", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return rpcResult(m.id, {});
    case "tools/list":
      return rpcResult(m.id, { tools: TOOLS });
    // Not offered, but some clients ask anyway.
    case "resources/list":
      return rpcResult(m.id, { resources: [] });
    case "resources/templates/list":
      return rpcResult(m.id, { resourceTemplates: [] });
    case "prompts/list":
      return rpcResult(m.id, { prompts: [] });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return rpcError(m.id, RPC.invalidParams, `Unknown tool: ${String(params.name)}`);
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      try {
        const problem = argumentProblem(tool, args);
        if (problem) throw new ToolError(problem);
        const result = await callTool({ user, origin }, tool.name, args);
        return rpcResult(m.id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
      } catch (e) {
        if (!(e instanceof ToolError)) logError("mcp.tool", e, { tool: tool.name });
        const text = e instanceof ToolError ? e.message : "Inkcheck could not do this right now. Try again in a moment.";
        return rpcResult(m.id, { content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return rpcError(m.id, RPC.methodNotFound, `Method not found: ${m.method}`);
  }
}

export async function POST(req: Request) {
  const origin = publicOrigin(req.headers);
  const token = bearerToken(req.headers.get("authorization"));
  let user: AssistantUser | null;
  try {
    user = await authenticate(token);
  } catch (e) {
    logError("mcp.auth", e);
    return json(rpcError(null, RPC.internal, "Inkcheck is not available right now."), { status: 503 });
  }
  if (!user) {
    const challenge = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"${token ? ', error="invalid_token", error_description="The token is invalid, expired or revoked."' : ""}`;
    return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Sign in to Inkcheck: this server needs an access token." } }, { status: 401, headers: { "WWW-Authenticate": challenge } });
  }

  const body = await readBody(req, MAX_BODY);
  if (body === null) return json(rpcError(null, RPC.invalidRequest, "The request is too large."), { status: 413 });
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return json(rpcError(null, RPC.parseError, "The body is not valid JSON."), { status: 400 });
  }
  if (!isRpcRequest(message)) {
    // A client's response to us needs no answer. Batches ended with protocol 2025-06-18.
    if (message && typeof message === "object" && ("result" in message || "error" in message)) return empty(202);
    return json(rpcError(null, RPC.invalidRequest, "Send one JSON-RPC request."), { status: 400 });
  }
  if (message.id === undefined || message.method.startsWith("notifications/")) return empty(202);
  return json(await handle(user, origin, message));
}

const noStream = () => json(rpcError(null, RPC.invalidRequest, "Use POST. This server has no event stream and no sessions."), { status: 405, headers: { Allow: "POST, OPTIONS" } });
export const GET = noStream;
export const DELETE = noStream;
export const OPTIONS = preflight;
