// Remote MCP endpoint (Streamable HTTP). Serves both the 2026-07-28 stateless
// protocol and 2025-era clients through the SDK's per-request handler.
//
// Origin: the spec asks servers to validate Origin against DNS rebinding, which
// matters for servers on localhost. This endpoint is public and anonymous: it
// uses no cookies or credentials and every action ends in an emailed
// confirmation, so a cross-origin caller gains nothing a direct caller doesn't.
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Route } from "./+types/mcp";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { buildMcpServer, MCP_LIMITS } from "~/lib/mcp.server";
import { hit } from "~/lib/rate-limit.server";

async function serve(request: Request): Promise<Response> {
  const ipHash = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (request.method === "POST" && ipHash && !(await hit(env.DB, `mcp:${ipHash}`, { limit: MCP_LIMITS.requestsPerIpHour, windowSeconds: 3600 })).ok) {
    return Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Rate limit exceeded. Try again later." } }, { status: 429, headers: { "Retry-After": "600" } });
  }
  const handler = createMcpHandler(() => buildMcpServer({ ipHash, clientName: null }), {
    onerror: (e) => console.error("mcp:", e.message),
    maxRequestBodySize: 256 * 1024,
  });
  return handler.fetch(request);
}

export const loader = ({ request }: Route.LoaderArgs) => serve(request);
export const action = ({ request }: Route.ActionArgs) => serve(request);
