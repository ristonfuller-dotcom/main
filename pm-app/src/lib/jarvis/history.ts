// Jarvis's conversation history, kept in the database per owner.
import "server-only";
import { asUser } from "@/lib/local/db";
import type { Turn } from "./brain";

export type SavedTurn = Turn & { id: string; at: string; tools: string[] };

export async function loadHistory(userId: string, limit = 60): Promise<SavedTurn[]> {
  return asUser(userId, async (tx) => {
    const { rows } = await tx.query<{ id: string; role: "user" | "assistant"; content: string; tools: string[]; created_at: string }>(
      `select id, role, content, tools, created_at from public.jarvis_messages
        where user_id = auth.uid() order by created_at desc, role desc limit $1`,
      [limit],
    );
    return rows.reverse().map((r) => ({ id: r.id, role: r.role, content: r.content, tools: r.tools ?? [], at: r.created_at }));
  });
}

export async function saveTurns(userId: string, page: string | null, turns: (Turn & { tools?: string[] })[]): Promise<void> {
  await asUser(userId, async (tx) => {
    // One second apart at most, in order, so the question always sorts before its answer.
    for (const [i, t] of turns.entries()) {
      await tx.query(
        "insert into public.jarvis_messages (user_id, role, content, page, tools, created_at) values (auth.uid(), $1, $2, $3, $4, now() + ($5 || ' milliseconds')::interval)",
        [t.role, t.content.slice(0, 20_000), page?.slice(0, 300) ?? null, t.tools ?? [], String(i)],
      );
    }
  });
}

export async function clearHistory(userId: string): Promise<void> {
  await asUser(userId, (tx) => tx.query("delete from public.jarvis_messages where user_id = auth.uid()"));
}
