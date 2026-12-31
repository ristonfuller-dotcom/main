// Daily log by voice (owner only): takes a recording made at the job and sends back the
// daily log written up, for the owner to fix and save. Nothing is saved here. Counts toward
// Jarvis's daily limit and monthly cap like a question (lib/jarvis/limits.ts).
import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { todayLocal } from "@/lib/format";
import { draftLog } from "@/lib/jarvis/log-draft";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { sameSite } from "@/lib/jarvis/same-site";
import { listenCents, transcribe, voiceReady, VoiceError } from "@/lib/jarvis/voice";
import { createClient } from "@/lib/supabase/server";
import { isDay, MAX_LOG_BYTES, MAX_LOG_SECONDS } from "@/lib/voice-log";

export const maxDuration = 120;

const reply = (status: number, body: object) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
const fail = (status: number, error: string) => reply(status, { error });

export async function POST(req: NextRequest) {
  if (!sameSite(req)) return fail(403, "Forbidden");
  const me = await getProfile();
  if (me?.role !== "owner") return fail(404, "Sign in as an owner to write up a daily log.");
  if (!process.env.ANTHROPIC_API_KEY || !voiceReady()) return fail(503, "Jarvis isn't set up to listen yet. Type the log below.");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // Cut off on the way up: the phone still has it and tries again.
    return fail(400, "The recording didn't come through. Try again.");
  }
  const audio = form.get("audio");
  if (!(audio instanceof Blob) || audio.size === 0) return fail(422, "There was no sound in that recording.");
  if (audio.size > MAX_LOG_BYTES) return fail(413, "That recording is too big to write up. Play it back and type the log below.");
  const today = todayLocal();
  const said = form.get("day");
  const day = isDay(said) && said <= today ? said : today;
  const seconds = Math.min(MAX_LOG_SECONDS, Math.max(1, Number(form.get("seconds")) || MAX_LOG_SECONDS));

  const supabase = await createClient();
  const projectId = String(form.get("project_id") ?? "");
  const { data: job } = await supabase.from("projects").select("id, name").eq("id", projectId).maybeSingle();
  if (!job) return fail(404, "That job isn't here anymore.");

  const claim = await claimQuestion(me.id, "log");
  if (!claim.ok) return fail(429, claim.reason);
  const started = Date.now();
  let cost = 0;
  const finish = (r: { answer?: string; status: "answered" | "failed"; error?: string }) =>
    finishQuestion(claim.id, { question: `Daily log by voice: ${job.name as string}`, ...r, costCents: cost, ms: Date.now() - started });
  try {
    const names = jobNames(supabase, projectId).catch(() => ({ subs: [], tasks: [] }));
    const heard = await transcribe(audio);
    cost += listenCents(seconds);
    if (!heard) {
      await finish({ status: "failed", error: "heard nothing" });
      return fail(422, "Jarvis couldn't hear any words in that one. Play it back to check.");
    }
    const r = await draftLog(heard, { day, job: job.name as string, ...(await names) });
    cost += r.costCents;
    await finish({ status: "answered", answer: heard, error: r.error });
    return reply(200, r.written);
  } catch (e) {
    const known = e instanceof VoiceError;
    if (!known) console.error("[jarvis] daily log failed", e);
    await finish({ status: "failed", error: String((e as Error)?.message ?? e) });
    return fail(502, known ? (e as Error).message : "Jarvis hit a problem. Try again.");
  }
}

/** The subs and open tasks on the job, so misheard names can be spelled right. */
async function jobNames(supabase: Awaited<ReturnType<typeof createClient>>, projectId: string): Promise<{ subs: string[]; tasks: string[] }> {
  const [contracts, tasks] = await Promise.all([
    supabase.from("subcontracts").select("sub_id").eq("project_id", projectId),
    supabase.from("schedule_tasks").select("name, sub_id, status").eq("project_id", projectId).limit(200),
  ]);
  const t = (tasks.data ?? []) as { name: string; sub_id: string | null; status: string }[];
  const ids = [...new Set([...((contracts.data ?? []) as { sub_id: string | null }[]), ...t].map((r) => r.sub_id).filter((v): v is string => !!v))];
  const { data: subs } = ids.length ? await supabase.from("subs").select("name").in("id", ids) : { data: [] };
  return { subs: ((subs ?? []) as { name: string }[]).map((s) => s.name), tasks: [...new Set(t.filter((x) => x.status !== "done").map((x) => x.name))].slice(0, 80) };
}
