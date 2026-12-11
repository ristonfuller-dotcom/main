// A small Model Context Protocol server (JSON-RPC over HTTP, JSON replies, no
// streaming, no sessions). It does only what a read-only connector needs:
// initialize, ping, tools/list and tools/call.
import "server-only";
import { asAdmin } from "@/lib/local/db";
import { TOOLS, ToolInputError, type Tool } from "./tools";
import type { Caller } from "./oauth";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER_INFO = { name: "job-manager", title: "Job Manager", version: "1.0.0" };
const INSTRUCTIONS =
  "Job Manager is MARS's construction job software. These tools read the Today list, what needs attention, jobs, schedules, schedule changes and daily logs. Dates are in Alaska time (YYYY-MM-DD). Nothing here can change data.";

type Id = string | number | null;
type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
export type RpcReply = { jsonrpc: "2.0"; id: Id; result?: unknown; error?: { code: number; message: string } };

const ok = (id: Id, result: unknown): RpcReply => ({ jsonrpc: "2.0", id, result });
const fail = (id: Id, code: number, message: string): RpcReply => ({ jsonrpc: "2.0", id, error: { code, message } });

const describe = (t: Tool) => ({
  name: t.name,
  title: t.title,
  description: t.description,
  inputSchema: t.inputSchema,
  annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

/** Write down every tool call, so the owner can see what a connection did. */
async function audit(caller: Caller, tool: string, args: unknown, ok: boolean, error: string | null, ms: number) {
  const json = JSON.stringify(args ?? {});
  await asAdmin((db) =>
    db.query("insert into public.mcp_audit (grant_id, user_id, tool, args, ok, error, ms) values ($1, $2, $3, $4::jsonb, $5, $6, $7)", [
      caller.grantId,
      caller.userId,
      tool.slice(0, 80),
      json.length > 2000 ? JSON.stringify({ truncated: json.slice(0, 2000) }) : json,
      ok,
      error?.slice(0, 500) ?? null,
      ms,
    ]),
  ).catch((e) => console.error("[mcp] audit failed", e));
}

async function callTool(id: Id, params: Record<string, unknown>, caller: Caller, origin: string): Promise<RpcReply> {
  const name = typeof params.name === "string" ? params.name : "";
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return fail(id, -32602, `Unknown tool: ${name || "(none)"}`);
  const args = params.arguments ?? {};
  if (typeof args !== "object" || Array.isArray(args) || args === null) return fail(id, -32602, "arguments must be an object");
  const started = Date.now();
  try {
    const out = await tool.run(args as Record<string, unknown>, { userId: caller.userId, origin });
    await audit(caller, name, args, true, null, Date.now() - started);
    return ok(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false });
  } catch (e) {
    const known = e instanceof ToolInputError;
    const message = known ? e.message : "Job Manager couldn't run that just now.";
    if (!known) console.error(`[mcp] ${name} failed`, e);
    await audit(caller, name, args, false, known ? message : String((e as Error)?.message ?? e), Date.now() - started);
    return ok(id, { content: [{ type: "text", text: message }], isError: true });
  }
}

/** Handle one JSON-RPC message. Returns null for notifications (no reply). */
export async function handleRpc(msg: Rpc, caller: Caller, origin: string): Promise<RpcReply | null> {
  const id: Id = typeof msg?.id === "string" || typeof msg?.id === "number" ? msg.id : null;
  const isNotification = msg && typeof msg === "object" && !("id" in msg);
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return fail(id, -32600, "Invalid request");
  }
  if (isNotification) return null;
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
  switch (msg.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS.map(describe) });
    case "tools/call":
      return callTool(id, params, caller, origin);
    default:
      return fail(id, -32601, `Method not found: ${msg.method}`);
  }
}
