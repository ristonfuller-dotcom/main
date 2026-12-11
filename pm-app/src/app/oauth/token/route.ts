// Swaps the one-time code for tokens, and refreshes them (form-encoded, RFC 6749).
import { connectorAvailable, json } from "@/lib/mcp/http";
import { OAuthError, exchangeCode, refreshTokens } from "@/lib/mcp/oauth";
import { allow } from "@/lib/mcp/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!connectorAvailable()) return json({ error: "not_available" }, 404);
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!allow(`token:${ip}`, 60, 60 * 1000)) return json({ error: "slow_down" }, 429);
  let form: URLSearchParams;
  try {
    const type = req.headers.get("content-type") ?? "";
    form = type.includes("application/json")
      ? new URLSearchParams(Object.entries((await req.json()) as Record<string, string>))
      : new URLSearchParams(await req.text());
  } catch {
    return json({ error: "invalid_request", error_description: "Couldn't read the request." }, 400);
  }
  const get = (k: string) => form.get(k) ?? undefined;
  try {
    const grant = get("grant_type");
    if (grant === "authorization_code") {
      return json(await exchangeCode({ code: get("code"), verifier: get("code_verifier"), clientId: get("client_id"), redirectUri: get("redirect_uri") }));
    }
    if (grant === "refresh_token") {
      return json(await refreshTokens({ refreshToken: get("refresh_token"), clientId: get("client_id") }));
    }
    return json({ error: "unsupported_grant_type" }, 400);
  } catch (e) {
    if (e instanceof OAuthError) return json({ error: e.code, error_description: e.message }, e.code === "invalid_client" ? 401 : 400);
    throw e;
  }
}
