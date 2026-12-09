import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { toCsv } from "@/lib/qbo";
import { createClient } from "@/lib/supabase/server";
import { todayLocal } from "@/lib/format";

type Task = { project_id: string; name: string; start_date: string | null; end_date: string | null; waiting_on: string | null; planned_days: number | null; baseline_start: string | null; baseline_end: string | null; actual_start: string | null; actual_finish: string | null; sub_id: string | null; status: string; percent_complete: number; after_task_id: string | null; notes: string | null; id: string };

const mdY = (iso: string) => { const [y, m, d] = iso.split("-"); return `${m}/${d}/${y}`; };
const STATUS: Record<string, string> = { done: "Done", in_progress: "In progress", not_started: "Not started" };

/** Schedule as a spreadsheet (opens in Excel). ?project=<id> for one job, otherwise every open job. */
export async function GET(req: Request) {
  const profile = await getProfile();
  if (profile?.role !== "owner" && profile?.role !== "crew") return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  const projectId = new URL(req.url).searchParams.get("project");
  let q = supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, sub_id, status, percent_complete, after_task_id, notes, waiting_on, planned_days, baseline_start, baseline_end, actual_start, actual_finish").order("start_date").order("sort");
  if (projectId) q = q.eq("project_id", projectId);
  const [{ data: rows }, { data: projects }, { data: subs }] = await Promise.all([
    q,
    supabase.from("projects").select("id, name, status"),
    supabase.from("subs").select("id, name"),
  ]);
  const jobs = new Map(((projects ?? []) as { id: string; name: string; status: string }[]).map((p) => [p.id, p]));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  let tasks = (rows ?? []) as Task[];
  if (!projectId) tasks = tasks.filter((t) => { const j = jobs.get(t.project_id); return j && !["lost", "done"].includes(j.status); });
  const taskName = new Map(tasks.map((t) => [t.id, t.name]));
  const days = (a: string | null, b: string | null) => !a || !b ? null : Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;
  const csv = toCsv([
    ["Job", "Task", "Sub", "Start", "Finish", "Days", "% done", "Status", "Starts after", "Waiting on", "Notes", "First planned start", "First planned finish", "Days later than planned", "Actual start", "Actual finish", "Actual days"],
    ...tasks.map((t) => [
      jobs.get(t.project_id)?.name ?? "",
      t.name,
      t.sub_id ? subName.get(t.sub_id) ?? "" : "",
      t.start_date ? mdY(t.start_date) : "Not scheduled yet",
      t.end_date ? mdY(t.end_date) : "",
      days(t.start_date, t.end_date) ?? t.planned_days ?? "",
      t.status === "done" ? 100 : t.percent_complete,
      STATUS[t.status] ?? t.status,
      t.after_task_id ? taskName.get(t.after_task_id) ?? "" : "",
      t.start_date ? "" : t.waiting_on ?? "",
      t.notes ?? "",
      t.baseline_start ? mdY(t.baseline_start) : "",
      t.baseline_end ? mdY(t.baseline_end) : "",
      t.baseline_end && (t.actual_finish ?? t.end_date) ? (days(t.baseline_end, t.actual_finish ?? t.end_date) ?? 1) - 1 : "",
      t.actual_start ? mdY(t.actual_start) : "",
      t.actual_finish ? mdY(t.actual_finish) : "",
      days(t.actual_start, t.actual_finish) ?? "",
    ]),
  ]);
  const job = projectId ? jobs.get(projectId)?.name : null;
  const slug = (job ?? "all-jobs").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "job";
  return new NextResponse("﻿" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schedule-${slug}-${todayLocal()}.csv"`,
    },
  });
}
