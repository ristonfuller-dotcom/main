// Has Claude read a job's plan PDFs and draft a scope for each trade. One call per
// reading, counted against Jarvis's monthly AI cap. It runs after the page has answered
// (a set takes a few minutes) and leaves the drafts in plan_reads for the owner to check.
// The plans are uploaded to Anthropic for the reading and deleted right after.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { asAdmin } from "@/lib/local/db";
import { costOf, mayHaveRun } from "@/lib/jarvis/brain";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { PLAN_SCHEMA, PLAN_SYSTEM, readPlanResult } from "./plan-scopes";

export const PLAN_MODEL = "claude-opus-5-6";
/** Longest answer, thinking included. */
const MAX_TOKENS = 64_000;
/**
 * The most one reading can cost, in US cents: a model that is sent at most a million
 * tokens ($4) and writes at most MAX_TOKENS ($1.28). Held back from the monthly cap until
 * the real cost is known. A 15-sheet set should come to well under $1.
 */
export const PLAN_HOLD_CENTS = 530;
/** A reading still going after this long was cut off (the app restarted). */
export const STALE_MINUTES = 30;
const CALL_TIMEOUT_MS = 25 * 60_000;

export type PlanFile = { id: string; name: string };
export type PlanClient = Pick<Anthropic, "beta" | "files" | "messages">;

class PlanError extends Error {}

/** Mark readings that were cut off by a restart as failed. What they held stays counted: they may have been billed. */
export async function clearStale(projectId: string): Promise<void> {
  await asAdmin((db) =>
    db.query(
      `update public.plan_reads set status = 'failed', finished_at = now(), error = 'The reading was cut off, probably by an app update. Start it again.'
        where project_id = $1 and status = 'reading' and created_at < now() - $2 * interval '1 minute'`,
      [projectId, STALE_MINUTES],
    ),
  );
}

export type Started = { ok: true; id: string; questionId: string } | { ok: false; reason: string };

/** Take the money for a reading from the monthly cap and open its row. Nothing is sent yet. */
export async function startPlanRead(userId: string, projectId: string, files: PlanFile[]): Promise<Started> {
  await clearStale(projectId);
  const { rows } = await asAdmin((db) =>
    db.query<{ id: string }>("insert into public.plan_reads (project_id, started_by, files) values ($1, $2, $3::jsonb) on conflict do nothing returning id", [projectId, userId, JSON.stringify(files)]),
  );
  if (!rows[0]) return { ok: false, reason: "The plans for this job are already being read." };
  const claim = await claimQuestion(userId, "plans", PLAN_HOLD_CENTS);
  if (!claim.ok) {
    await asAdmin((db) => db.query("delete from public.plan_reads where id = $1", [rows[0].id]));
    return claim;
  }
  return { ok: true, id: rows[0].id, questionId: claim.id };
}

/** Do the reading and save what came back. Never throws: a failure is saved on the row for the page to show. */
export async function runPlanRead(read: { id: string; questionId: string }, job: string, files: File[], client: PlanClient = new Anthropic()): Promise<void> {
  const began = Date.now();
  let cost = 0;
  let error: string | null = null;
  let result: unknown = null;
  const uploaded: string[] = [];
  try {
    for (const file of files) uploaded.push((await client.files.upload({ file, expires_in_seconds: 3600 })).id);
    const content: Anthropic.ContentBlockParam[] = files.flatMap((f, i): Anthropic.ContentBlockParam[] => [
      { type: "text", text: `File ${i + 1}: ${f.name}` },
      { type: "document", source: { type: "file", file_id: uploaded[i] } },
    ]);
    content.push({ type: "text", text: `These are the plans for the job "${job}". List the sheets, then draft the scope for each trade.` });
    let message: Anthropic.Message;
    try {
      // One attempt: the SDK's own retries could pay for the same reading twice.
      message = await client.messages
        .stream(
          {
            model: PLAN_MODEL,
            max_tokens: MAX_TOKENS,
            thinking: { type: "adaptive" },
            output_config: { effort: "high", format: { type: "json_schema", schema: PLAN_SCHEMA } },
            system: PLAN_SYSTEM,
            messages: [{ role: "user", content }],
          },
          { maxRetries: 0, timeout: CALL_TIMEOUT_MS },
        )
        .finalMessage();
    } catch (e) {
      if (mayHaveRun(e)) cost = PLAN_HOLD_CENTS;
      throw e;
    }
    cost = costOf(message.usage);
    if (message.stop_reason === "max_tokens") throw new PlanError("That was too much for one reading. Pick fewer files, or split the set into smaller PDFs.");
    if (message.stop_reason !== "end_turn") throw new PlanError("Claude couldn't finish those plans. Try again, or pick fewer files.");
    const text = message.content.filter((b): b is Anthropic.TextBlock => b.type === "text").at(-1)?.text ?? "";
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new PlanError("The drafts came back garbled. Try again.");
    }
    const read = readPlanResult(raw, files.length);
    if (!read.trades.length) throw new PlanError("Claude found no trade work in those files. Check that they're the building plans.");
    result = read;
  } catch (e) {
    if (!(e instanceof PlanError)) console.error("[plans] reading failed", e);
    error = explain(e);
  }
  for (const id of uploaded) await client.files.delete(id).catch(() => {}); // They expire in an hour anyway.
  await asAdmin((db) =>
    db.query("update public.plan_reads set status = $2, result = $3::jsonb, error = $4, cost_cents = $5, finished_at = now() where id = $1", [
      read.id,
      error ? "failed" : "ready",
      result ? JSON.stringify(result) : null,
      error,
      Math.round(cost * 100) / 100,
    ]),
  ).catch((e) => console.error("[plans] couldn't save the reading", e));
  await finishQuestion(read.questionId, { question: `Read the plans for ${job}`, status: error ? "failed" : "answered", error: error ?? undefined, costCents: cost, ms: Date.now() - began });
}

function explain(e: unknown): string {
  if (e instanceof PlanError) return e.message;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return "The Anthropic API key wasn't accepted.";
  if (e instanceof Anthropic.RateLimitError) return "Anthropic is limiting how much can be read right now. Wait a few minutes and try again.";
  if (e instanceof Anthropic.APIConnectionError) return "Lost the connection to Anthropic. Try again.";
  if (e instanceof Anthropic.APIError && (e.status === 400 || e.status === 413)) {
    if (/credit balance/i.test(e.message)) return "The Anthropic account is out of credit. Add some at console.anthropic.com under Billing, then try again.";
    // Say why in Anthropic's own words: it could be the file, or the account.
    const why = (e.error as { error?: { message?: unknown } } | undefined)?.error?.message;
    return `Claude couldn't open those plans. They may be locked with a password or have too many pages (600 at most).${typeof why === "string" && why ? ` Anthropic's reason: ${why.slice(0, 300)}` : ""}`;
  }
  return "Reading the plans failed. Try again in a minute.";
}
