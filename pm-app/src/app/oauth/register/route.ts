// Dynamic client registration (RFC 7591): Claude registers itself here.
import { connectorAvailable, json } from "@/lib/mcp/http";
import { OAuthError, registerClient } from "@/lib/mcp/oauth";
import { allow } from "@/lib/mcp/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!connectorAvailable()) return json({ error: "not_available" }, 404);
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!allow(`register:${ip}`, 20, 60 * 60 * 1000)) return json({ error: "slow_down", error_description: "Too many registrations. Try again later." }, 429);
  let meta: Record<string, unknown>;
  try {
    meta = (await req.json()) as Record<string, unknown>;
    if (!meta || typeof meta !== "object") throw new Error();
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "Send the client details as JSON." }, 400);
  }
  if (meta.token_endpoint_auth_method && meta.token_endpoint_auth_method !== "none") {
    return json({ error: "invalid_client_metadata", error_description: "Only public clients (token_endpoint_auth_method none) are supported." }, 400);
  }
  try {
    const c = await registerClient(meta);
    return json(
      {
        client_id: c.client_id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: c.client_name ?? undefined,
        redirect_uris: c.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  } catch (e) {
    if (e instanceof OAuthError) return json({ error: e.code, error_description: e.message }, 400);
    throw e;
  }
}
