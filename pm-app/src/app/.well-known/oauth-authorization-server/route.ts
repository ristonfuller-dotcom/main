// Job Manager's sign-in server details (RFC 8414).
import { connectorAvailable, json, publicOrigin } from "@/lib/mcp/http";
import { SCOPES } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  if (!connectorAvailable()) return json({ error: "not_available" }, 404);
  const base = publicOrigin(req);
  return json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    scopes_supported: [...SCOPES, "offline_access"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  });
}
