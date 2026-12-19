// Jarvis conversation: GET = what's switched on + the saved conversation,
// POST {text, page} = ask a question, DELETE = start a fresh conversation.
import { json, publicOrigin } from "@/lib/mcp/http";
import { allow } from "@/lib/mcp/rate-limit";
import { ask, brainOn } from "@/lib/jarvis/brain";
import { voiceOn } from "@/lib/jarvis/voice";
import { clearHistory, loadHistory, saveTurns } from "@/lib/jarvis/history";
import { ownerOrError } from "../guard";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const QUESTIONS_PER_MINUTE = 12;

export async function GET() {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  const history = process.env.PM_LOCAL === "1" ? await loadHistory(who.profile.id).catch(() => []) : [];
  return json({ brain: brainOn(), voice: voiceOn(), history });
}

export async function POST(req: Request) {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  if (!brainOn()) return json({ error: "Jarvis's brain is off. Add ANTHROPIC_API_KEY in Railway to turn it on." }, 503);
  if (!allow(`jarvis:${who.profile.id}`, QUESTIONS_PER_MINUTE, 60_000)) return json({ error: "One moment, sir. That's a lot of questions in a minute." }, 429);
  let body: { text?: unknown; page?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 4000) : "";
  const page = typeof body.page === "string" ? body.page.slice(0, 300) : null;
  if (!text) return json({ error: "Say or type something first." }, 400);
  const userId = who.profile.id;
  try {
    const history = await loadHistory(userId, 30);
    const reply = await ask(text, history, page, { userId, origin: publicOrigin(req), who: who.profile.full_name || who.profile.email });
    await saveTurns(userId, page, [
      { role: "user", content: text },
      { role: "assistant", content: reply.text, tools: reply.tools },
    ]);
    return json(reply);
  } catch (e) {
    console.error("[jarvis] ask failed", e);
    return json({ error: e instanceof Error ? e.message : "Something went wrong." }, 502);
  }
}

export async function DELETE() {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  await clearHistory(who.profile.id);
  return json({ ok: true });
}
