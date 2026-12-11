// Where Claude learns how to sign in to the connector (RFC 9728).
import { connectorAvailable, json, mcpUrl, publicOrigin } from "@/lib/mcp/http";
import { SCOPES } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  if (!connectorAvailable()) return json({ error: "not_available" }, 404);
  return json({
    resource: mcpUrl(req),
    authorization_servers: [publicOrigin(req)],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Job Manager",
  });
}
