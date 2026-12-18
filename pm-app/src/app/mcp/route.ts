// The address Claude connects to: https://<your Job Manager>/mcp
// Reads Job Manager, and changes list items for a connection allowed to.
// Every call needs a token from the Allow screen (/oauth/authorize).
import { bearer, connectorAvailable, json, publicOrigin, unauthorized } from "@/lib/mcp/http";
import { verifyAccessToken } from "@/lib/mcp/oauth";
import { handleRpc, type RpcReply } from "@/lib/mcp/server";
import { allow } from "@/lib/mcp/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const CALLS_PER_MINUTE = 60;

export async function POST(req: Request) {
  if (!connectorAvailable()) return json({ error: "Connecting apps only works on the online version of Job Manager." }, 501);
  const caller = await verifyAccessToken(bearer(req));
  if (!caller) return unauthorized(req);
  if (!allow(`mcp:${caller.grantId}`, CALLS_PER_MINUTE, 60 * 1000)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many calls. Wait a minute and try again." } }, 429, { "Retry-After": "60" });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const origin = publicOrigin(req);
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
    const replies = (await Promise.all(body.map((m) => handleRpc(m, caller, origin)))).filter((r): r is RpcReply => r !== null);
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const reply = await handleRpc(body as Parameters<typeof handleRpc>[0], caller, origin);
  return reply ? json(reply) : new Response(null, { status: 202 });
}

// No server-to-app stream and no sessions: say so plainly.
export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
