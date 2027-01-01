import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { ProjectHeader } from "@/components/ProjectHeader";
import { VoiceLog } from "@/components/VoiceLog";
import { getProfile } from "@/lib/auth";
import { voiceReady } from "@/lib/jarvis/voice";
import { deleteDailyLog, saveDailyLog } from "../../field-actions";

/* eslint-disable @next/next/no-img-element -- photos come from our own /files route */
export const metadata = { title: "Daily logs" };

type Log = { id: string; log_date: string; weather: string | null; temp_f: number | null; crew_count: number | null; work_done: string | null; issues: string | null; updated_at: string };
type Doc = { id: string; file_name: string; content_type: string | null; daily_log_id: string };

export default async function LogsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string; edit?: string }> }) {
  const { id } = await params;
  const { error, edit, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const { data: rows } = await supabase.from("daily_logs").select("*").eq("project_id", id).order("log_date", { ascending: false }).limit(60);
  const logs = (rows ?? []) as Log[];
  const ids = logs.map((l) => l.id);
  const [{ data: docRows }, { data: voiceRows }] = logs.length
    ? await Promise.all([
        supabase.from("documents").select("id, file_name, content_type, daily_log_id").in("daily_log_id", ids),
        supabase.from("daily_log_voice").select("daily_log_id, heard").in("daily_log_id", ids).order("created_at"),
      ])
    : [{ data: [] }, { data: [] }];
  const said = new Map<string, string[]>();
  for (const v of (voiceRows ?? []) as { daily_log_id: string; heard: string }[]) said.set(v.daily_log_id, [...(said.get(v.daily_log_id) ?? []), v.heard]);
  const me = await getProfile();
  const photos = new Map<string, Doc[]>();
  for (const d of (docRows ?? []) as Doc[]) photos.set(d.daily_log_id, [...(photos.get(d.daily_log_id) ?? []), d]);
  const today = todayLocal();
  const editing = logs.find((l) => l.log_date === (edit ?? today));

  return (
    <>
      <ProjectHeader id={id} name={project.name as string} title="Daily logs" active="logs" error={error} ok={ok} />
      {me?.role === "owner" && (
        <VoiceLog
          ownerId={me.id}
          projectId={id}
          job={project.name as string}
          ready={Boolean(process.env.ANTHROPIC_API_KEY) && voiceReady()}
          logs={logs.map(({ log_date, work_done, issues }) => ({ log_date, work_done, issues }))}
        />
      )}
      <form key={`${editing?.id ?? "new"}:${editing?.updated_at ?? today}`} action={saveDailyLog} className="card stack">
        <h2 style={{ margin: 0 }}>{editing ? `Log for ${date(editing.log_date)}` : "Today's log"}</h2>
        <p className="small muted" style={{ margin: 0 }}>One log per day. Saving the same date again updates it and adds any new photos.</p>
        <input type="hidden" name="project_id" value={id} />
        <div className="row">
          <label>Date<input name="log_date" type="date" defaultValue={editing?.log_date ?? today} /></label>
          <label>Weather<input name="weather" defaultValue={editing?.weather ?? ""} placeholder="Clear, snow, rain" /></label>
          <label>Temp °F<input name="temp_f" type="number" defaultValue={editing?.temp_f ?? ""} style={{ width: 80 }} /></label>
          <label>Crew on site<input name="crew_count" type="number" min="0" defaultValue={editing?.crew_count ?? ""} style={{ width: 80 }} /></label>
        </div>
        <label>Work done<textarea name="work_done" rows={3} defaultValue={editing?.work_done ?? ""} /></label>
        <label>Issues, delays, deliveries<textarea name="issues" rows={2} defaultValue={editing?.issues ?? ""} /></label>
        <label>Photos<input name="photos" type="file" accept="image/*,application/pdf" multiple /></label>
        <div><button className="btn primary">Save log</button></div>
      </form>

      {logs.length === 0 ? <p className="muted">No logs yet.</p> : logs.map((l) => (
        <section key={l.id} className="card stack">
          <div className="page-head" style={{ margin: 0 }}>
            <h2 style={{ margin: 0 }}>{date(l.log_date)}</h2>
            <div className="row">
              <a className="btn small" href={`/projects/${id}/logs?edit=${l.log_date}`}>Edit</a>
              <details>
                <summary className="small">Delete</summary>
                <form action={deleteDailyLog}>
                  <input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={l.id} />
                  <button className="btn small danger">Delete this log and its photos</button>
                </form>
              </details>
            </div>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            {[l.weather, l.temp_f !== null ? `${l.temp_f}°F` : null, l.crew_count !== null ? `${l.crew_count} on site` : null].filter(Boolean).join(" · ") || "No conditions noted"}
          </p>
          {l.work_done && <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{l.work_done}</p>}
          {l.issues && <p className="error" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{l.issues}</p>}
          {said.has(l.id) && (
            <details className="small">
              <summary>What was said</summary>
              {said.get(l.id)!.map((h, i) => <p key={i} style={{ whiteSpace: "pre-wrap" }}>{h}</p>)}
            </details>
          )}
          {(photos.get(l.id) ?? []).length > 0 && (
            <div className="photo-grid">
              {photos.get(l.id)!.map((p) => (
                <a key={p.id} href={`/files/${p.id}`} target="_blank" rel="noreferrer">
                  {p.content_type?.startsWith("image/") && p.content_type !== "image/heic"
                    ? <img src={`/files/${p.id}`} alt={p.file_name} loading="lazy" />
                    : <span className="small">{p.file_name}</span>}
                </a>
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
}
