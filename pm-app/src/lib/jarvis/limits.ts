// Jarvis's limits, held in the database so two tabs or a double tap can't slip past:
// at most JARVIS_DAILY_LIMIT questions a day (Alaska time, default 50) and at most
// JARVIS_MONTHLY_CAP_USD of estimated spending a month (default $20).
import "server-only";
import { asAdmin } from "@/lib/local/db";
import { MAX_QUESTION_CENTS } from "./brain";
import { MAX_LISTEN_CENTS, MAX_SPOKEN_CHARS, SPEAK_CENTS_PER_CHAR } from "./voice";

export const dailyLimit = () => Math.max(1, Number(process.env.JARVIS_DAILY_LIMIT) || 50);
export const monthlyCapCents = () => Math.max(1, Number(process.env.JARVIS_MONTHLY_CAP_USD) || 20) * 100;

/**
 * Held back from the monthly allowance when a question starts, before any paid call, so
 * questions asked at the same time can't spend the same money. It covers the worst case:
 * Claude never goes past MAX_QUESTION_CENTS ($1.00), speaking the longest answer
 * (1,000 characters) is about 30 cents, and listening to the biggest recording is counted
 * at 10 cents. A daily log by voice may bring a bigger recording (6 MB, at most about 33
 * cents of listening) but is never spoken, so it fits too. It is replaced by the real cost when the answer is done.
 */
export const RESERVE_CENTS = Math.ceil(MAX_QUESTION_CENTS + MAX_SPOKEN_CHARS * SPEAK_CENTS_PER_CHAR + MAX_LISTEN_CENTS);

export type Claim = { ok: true; id: string } | { ok: false; reason: string };

/** Take one question from today's allowance, or say why not. holdCents is the most it could cost. */
export async function claimQuestion(userId: string, how: "voice" | "typed" | "briefing" | "log" | "plans", holdCents = RESERVE_CENTS): Promise<Claim> {
  return asAdmin((db) =>
    db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtextextended('jarvis:' || $1::text, 0))", [userId]);
      const { rows } = await tx.query<{ today: number; month_cents: string }>(
        `select
           count(*) filter (where (asked_at at time zone 'America/Anchorage')::date = (now() at time zone 'America/Anchorage')::date)::int as today,
           coalesce(sum(cost_cents) filter (where date_trunc('month', asked_at at time zone 'America/Anchorage') = date_trunc('month', now() at time zone 'America/Anchorage')), 0)::text as month_cents
         from public.jarvis_questions where user_id = $1 and asked_at > now() - interval '32 days'`,
        [userId],
      );
      const today = rows[0]?.today ?? 0;
      const month = Number(rows[0]?.month_cents ?? 0);
      if (today >= dailyLimit()) return { ok: false as const, reason: `That's ${dailyLimit()} questions today, Jarvis's daily limit. Ask again tomorrow.` };
      if (month + holdCents > monthlyCapCents()) {
        const cap = `$${(monthlyCapCents() / 100).toFixed(0)}`;
        if (how === "plans") {
          return { ok: false as const, reason: `Reading plans shares Jarvis's ${cap} monthly AI cap. $${(month / 100).toFixed(2)} is used, and a reading needs $${(holdCents / 100).toFixed(2)} free to start. It resets on the 1st.` };
        }
        return { ok: false as const, reason: `Jarvis has reached this month's spending cap ($${(monthlyCapCents() / 100).toFixed(0)}). It resets on the 1st.` };
      }
      const ins = await tx.query<{ id: string }>("insert into public.jarvis_questions (user_id, how, cost_cents) values ($1, $2, $3) returning id", [userId, how, holdCents]);
      return { ok: true as const, id: ins.rows[0].id };
    }),
  );
}

export async function finishQuestion(
  id: string,
  r: { question?: string; answer?: string; spoken?: string; tools?: string[]; status: "answered" | "failed"; error?: string; costCents: number; ms: number },
): Promise<void> {
  await asAdmin((db) =>
    db.query(
      `update public.jarvis_questions set question = $2, answer = $3, spoken = $4, tools = $5, status = $6, error = $7, cost_cents = $8, ms = $9 where id = $1`,
      [
        id,
        r.question?.slice(0, 2000) ?? null,
        r.answer?.slice(0, 8000) ?? null,
        r.spoken?.slice(0, 1000) ?? null,
        r.tools ?? [],
        r.status,
        r.error?.slice(0, 500) ?? null,
        Math.round(r.costCents * 100) / 100,
        r.ms,
      ],
    ),
  ).catch((e) => console.error("[jarvis] couldn't save the question", e));
}
