// A small Model Context Protocol server (JSON-RPC over HTTP, JSON replies, no
// streaming, no sessions): initialize, ping, tools/list and tools/call. The
// list tools that change data only run for a connection allowed to
// (scope list:write); everything else is read-only.
import "server-only";
import { asAdmin } from "@/lib/local/db";
import { TOOLS, ToolInputError, type Tool } from "./tools";
import { canWriteList, type Caller } from "./oauth";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER_INFO = { name: "job-manager", title: "Job Manager", version: "1.2.0" };
const INSTRUCTIONS =
  "Job Manager is MARS's construction job software. These tools read the Today list, what needs attention, jobs, schedules, schedule changes and daily logs, and (read-only) each job's costs by category and cost type, $/sf across jobs, bids, subs with their paperwork, and sub bills. Dates are in Alaska time (YYYY-MM-DD). The list tools (add_to_my_list, set_item_done, move_list_item) can add items to the shared Today list, mark them done or not done, and move their day, due date or job; they need the connection to have been allowed to change the list. The email tools (get_tracked_emails, track_email, finish_email) keep email conversations that need an answer on the same list. If the person connected Outlook in Settings, Job Manager also checks for new mail itself every hour; these tools never return the mail. Nothing can delete anything or change schedules, money, bills or subs.";
const WRITE_REFUSED =
  "This connection can only read. To let Claude change list items, disconnect Job Manager in Claude, connect it again and tap Allow.";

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
  annotations: { title: t.title, readOnlyHint: !t.writes, destructiveHint: false, idempotentHint: !t.writes, openWorldHint: false },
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
  if (tool.writes && !canWriteList(caller.scope)) {
    await audit(caller, name, args, false, "no list:write scope", Date.now() - started);
    return ok(id, { content: [{ type: "text", text: WRITE_REFUSED }], isError: true });
  }
  try {
    const out = await tool.run(args as Record<string, unknown>, { userId: caller.userId, origin, who: caller.name || caller.email });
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
