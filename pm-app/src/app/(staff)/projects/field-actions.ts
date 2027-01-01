"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { money, todayLocal } from "@/lib/format";
import { attachToDailyLog, pickedFiles } from "@/lib/files";
import { createClient } from "@/lib/supabase/server";
import { isDay, type LogDraft } from "@/lib/voice-log";

const go = (projectId: string, tab: string, error?: string | null, ok?: string): never => {
  const path = `/projects/${projectId}/${tab}`;
  revalidatePath(path);
  revalidatePath(`/projects/${projectId}`);
  redirect(`${path}${error ? `?error=${encodeURIComponent(error)}` : ok ? `?ok=${encodeURIComponent(ok)}` : ""}`);
};
const pid = (fd: FormData) => text(fd, "project_id")!;

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export async function saveTask(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const id = text(fd, "id");
  let start = text(fd, "start_date");
  let end = text(fd, "end_date");
  const days = num(fd, "days");
  const after = text(fd, "after_task_id");
  const supabase = await createClient();
  if (!text(fd, "name")) go(projectId, "schedule", "Give the task a name.");
  // Waiting on another task with no start date: start the day after it ends.
  // If that task has no dates yet either, this one waits with it.
  let waitsOnUndated = false;
  if (!start && after) {
    const { data: pred } = await supabase.from("schedule_tasks").select("end_date").eq("id", after).maybeSingle();
    if (pred?.end_date) {
      const d = new Date(`${pred.end_date as string}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      start = d.toISOString().slice(0, 10);
    } else if (pred) {
      waitsOnUndated = true;
    }
  }
  if (!start && end) start = end;
  if (start && !end && days > 0) {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Math.round(days) - 1);
    end = d.toISOString().slice(0, 10);
  }
  if (start && end && end < start) go(projectId, "schedule", "The end date is before the start date.");
  // No start date: the task goes on the "Not scheduled yet" list until it gets one.
  const planned = days > 0 ? Math.min(3650, Math.round(days)) : null;
  const fields = {
    name: text(fd, "name"),
    start_date: start,
    end_date: start ? end ?? start : null,
    sub_id: text(fd, "sub_id"),
    notes: text(fd, "notes"),
    after_task_id: after,
    waiting_on: start ? null : text(fd, "waiting_on"),
    planned_days: start ? null : planned,
  };
  const { error } = id
    ? await supabase.from("schedule_tasks").update(fields).eq("id", id)
    : await supabase.from("schedule_tasks").insert({ ...fields, project_id: projectId });
  const ok = start
    ? (id ? "Task saved." : "Task added.")
    : waitsOnUndated
      ? "Saved under Not scheduled yet. It gets dates as soon as the task it waits on does."
      : "Saved under Not scheduled yet. Add a start date when you know it.";
  go(projectId, "schedule", error?.message, ok);
}

/**
 * Set a task's % done from the schedule list. Returns a message instead of
 * redirecting so the screen stays on that task. The % drives the status
 * (0 = not started, 100 = done); see the database trigger.
 */
export async function setTaskPercent(projectId: string, id: string, percent: number): Promise<{ error?: string }> {
  await requireStaff();
  if (!Number.isFinite(percent)) return { error: "Pick a % done." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("schedule_tasks")
    .update({ percent_complete: Math.min(100, Math.max(0, Math.round(percent))) })
    .eq("id", id)
    .eq("project_id", projectId)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Task not found. Refresh the page." };
  revalidatePath(`/projects/${projectId}/schedule`);
  revalidatePath(`/projects/${projectId}`);
  return {};
}

/**
 * Change a task's start and end right in the schedule list. Returns a message
 * instead of redirecting so the screen stays where it is. The database moves
 * the tasks waiting on this one and logs the change in schedule history.
 */
export async function setTaskDates(projectId: string, id: string, start: string, end: string): Promise<{ error?: string }> {
  await requireStaff();
  const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!isDate(start) || !isDate(end)) return { error: "Pick both dates." };
  if (end < start) return { error: "End is before start." };
  const supabase = await createClient();
  const { error } = await supabase.from("schedule_tasks").update({ start_date: start, end_date: end }).eq("id", id).eq("project_id", projectId);
  if (error) return { error: error.message };
  revalidatePath(`/projects/${projectId}/schedule`);
  revalidatePath(`/projects/${projectId}`);
  return {};
}

/** Running late: add days to one task. Only the tasks waiting on it move. */
export async function delayTask(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const days = Math.round(num(fd, "days"));
  if (!days) go(projectId, "schedule", "Enter how many days.");
  const supabase = await createClient();
  const { data: t } = await supabase.from("schedule_tasks").select("start_date, end_date").eq("id", text(fd, "id")!).maybeSingle();
  if (!t) go(projectId, "schedule", "Task not found.");
  if (!t!.end_date) go(projectId, "schedule", "That task has no dates yet. Give it a start date first.");
  const d = new Date(`${t!.end_date as string}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const end = d.toISOString().slice(0, 10);
  if (end < (t!.start_date as string)) go(projectId, "schedule", "That would end the task before it starts.");
  const { error } = await supabase.from("schedule_tasks").update({ end_date: end, change_reason: `Running ${days > 0 ? "late" : "early"}, ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"}` }).eq("id", text(fd, "id")!);
  go(projectId, "schedule", error?.message);
}

export async function deleteTask(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("schedule_tasks").delete().eq("id", text(fd, "id")!);
  go(pid(fd), "schedule", error?.message);
}

/** Push every task from a date on by N days (weather, late delivery). */
export async function shiftTasks(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const from = text(fd, "from");
  const days = Math.round(num(fd, "days"));
  if (!from || !days) go(projectId, "schedule", "Pick a date and the number of days.");
  const supabase = await createClient();
  const { data: tasks } = await supabase
    .from("schedule_tasks")
    .select("id, start_date, end_date")
    .eq("project_id", projectId)
    .gte("start_date", from);
  const add = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  for (const t of tasks ?? []) {
    const { error } = await supabase
      .from("schedule_tasks")
      .update({ start_date: add(t.start_date as string), end_date: add(t.end_date as string), change_reason: `Whole job pushed ${days} day${Math.abs(days) === 1 ? "" : "s"}` })
      .eq("id", t.id as string);
    if (error) go(projectId, "schedule", error.message);
  }
  go(projectId, "schedule");
}

// ---------------------------------------------------------------------------
// Daily logs
// ---------------------------------------------------------------------------

export async function saveDailyLog(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  let photos: File[];
  try {
    photos = pickedFiles(fd, "photos");
  } catch (e) {
    go(projectId, "logs", (e as Error).message);
  }
  const supabase = await createClient();
  const date = text(fd, "log_date") ?? todayLocal();
  const fields = {
    weather: text(fd, "weather"),
    temp_f: text(fd, "temp_f") ? Math.round(num(fd, "temp_f")) : null,
    crew_count: text(fd, "crew_count") ? Math.round(num(fd, "crew_count")) : null,
    work_done: text(fd, "work_done"),
    issues: text(fd, "issues"),
  };
  const { data: existing } = await supabase.from("daily_logs").select("id").eq("project_id", projectId).eq("log_date", date).maybeSingle();
  let logId = existing?.id as string | undefined;
  if (logId) {
    const { error } = await supabase.from("daily_logs").update(fields).eq("id", logId);
    if (error) go(projectId, "logs", error.message);
  } else {
    const { data, error } = await supabase.from("daily_logs").insert({ ...fields, project_id: projectId, log_date: date }).select("id").single();
    if (error || !data) go(projectId, "logs", error?.message ?? "Could not save the log.");
    logId = (data as { id: string }).id;
  }
  for (const f of photos!) {
    try {
      await attachToDailyLog(supabase, f, { id: logId!, project_id: projectId });
    } catch (e) {
      go(projectId, "logs", `Log saved, but a photo didn't upload: ${(e as Error).message}`);
    }
  }
  go(projectId, "logs", null, `Log saved for ${date}.`);
}

/**
 * Save a log written up from a recording. Added to the day's log, never over it, and safe
 * to send twice. Answers instead of redirecting: with no signal the page keeps the draft.
 */
export async function saveVoiceLog(id: string, projectId: string, d: LogDraft, heard: string): Promise<{ error?: string; already?: boolean }> {
  await requireStaff();
  if (!isDay(d.log_date)) return { error: "Pick the date." };
  if (d.log_date > todayLocal()) return { error: "That date hasn't happened yet." };
  const whole = (v: string) => (v.trim() ? Math.round(Number(v)) : null);
  const temp = whole(d.temp_f);
  const crew = whole(d.crew_count);
  if (Number.isNaN(temp) || Number.isNaN(crew)) return { error: "Temp and crew have to be numbers." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_voice_log", {
    p_id: id, p_project_id: projectId, p_date: d.log_date, p_weather: d.weather, p_temp: temp, p_crew: crew,
    p_work: d.work_done, p_issues: d.issues, p_heard: heard,
  });
  if (error) return { error: error.message };
  revalidatePath(`/projects/${projectId}/logs`);
  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/today");
  const row = (Array.isArray(data) ? data[0] : data) as { already?: boolean } | null;
  return { already: row?.already === true };
}

export async function deleteDailyLog(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("daily_logs").delete().eq("id", text(fd, "id")!);
  go(pid(fd), "logs", error?.message);
}

// ---------------------------------------------------------------------------
// To-dos and punch list
// ---------------------------------------------------------------------------

export async function addTodo(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const lines = (text(fd, "titles") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) go(projectId, "todos", "Type at least one item.");
  const supabase = await createClient();
  const { error } = await supabase.from("todos").insert(
    lines.map((title) => ({
      project_id: projectId,
      kind: text(fd, "kind") === "punch" ? "punch" : "todo",
      title,
      location: text(fd, "location"),
      assigned_sub_id: text(fd, "assigned_sub_id"),
      due_date: text(fd, "due_date"),
    })),
  );
  go(projectId, "todos", error?.message, `Added ${lines.length} item${lines.length > 1 ? "s" : ""}.`);
}

export async function toggleTodo(fd: FormData) {
  const me = await requireStaff();
  const supabase = await createClient();
  const done = text(fd, "done") === "1";
  const { error } = await supabase
    .from("todos")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", text(fd, "id")!);
  go(pid(fd), "todos", error?.message);
}

export async function deleteTodo(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").delete().eq("id", text(fd, "id")!);
  go(pid(fd), "todos", error?.message);
}

// ---------------------------------------------------------------------------
// Selections
// ---------------------------------------------------------------------------

export async function addSelection(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  if (!text(fd, "category") || !text(fd, "item")) go(projectId, "selections", "Give the selection a category and an item.");
  const supabase = await createClient();
  const { error } = await supabase.from("selections").insert({
    project_id: projectId,
    category: text(fd, "category"),
    item: text(fd, "item"),
    allowance: num(fd, "allowance"),
    due_date: text(fd, "due_date"),
  });
  go(projectId, "selections", error?.message);
}

export async function addOption(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const link = text(fd, "link");
  if (link && !/^https?:\/\//i.test(link)) go(projectId, "selections", "Links must start with http:// or https://");
  const supabase = await createClient();
  const { error } = await supabase.from("selection_options").insert({
    selection_id: text(fd, "selection_id"),
    name: text(fd, "name"),
    price: num(fd, "price"),
    notes: text(fd, "notes"),
    link,
  });
  go(projectId, "selections", error?.message);
}

export async function deleteOption(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("selection_options").delete().eq("id", text(fd, "id")!);
  go(pid(fd), "selections", error?.message);
}

export async function chooseForClient(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.rpc("choose_selection", {
    p_selection_id: text(fd, "selection_id"),
    p_option_id: text(fd, "option_id"),
    p_notes: "",
  });
  go(pid(fd), "selections", error?.message);
}

async function defaultMarkup(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data } = await supabase.from("company_settings").select("default_markup_pct").maybeSingle();
  return Number(data?.default_markup_pct ?? 0);
}

/** Lock in the choice. Over the allowance? Start a change order for the difference. */
export async function approveSelection(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { data: sel } = await supabase.from("selections").select("*").eq("id", id).maybeSingle();
  if (!sel?.chosen_option_id) go(projectId, "selections", "Nothing is chosen yet.");
  const { data: opt } = await supabase.from("selection_options").select("name, price").eq("id", sel!.chosen_option_id as string).maybeSingle();
  const over = Math.round((Number(opt?.price ?? 0) - Number(sel!.allowance)) * 100) / 100;
  // Overages carry your markup (default from Settings); credits go back at cost.
  const markupPct = over > 0 ? Math.min(100, Math.max(0, text(fd, "markup_pct") === null ? await defaultMarkup(supabase) : num(fd, "markup_pct"))) : 0;
  const price = Math.round(over * (1 + markupPct / 100) * 100) / 100;
  let coId: string | null = null;
  if (over !== 0 && text(fd, "make_co") === "1") {
    const { data: co, error } = await supabase
      .from("change_orders")
      .insert({
        project_id: projectId,
        title: `${sel!.category}: ${sel!.item} (${opt?.name})`,
        description:
          `Selection ${over > 0 ? "over" : "under"} the allowance of ${money(Number(sel!.allowance))} by ${money(Math.abs(over))}` +
          (markupPct ? `, plus ${markupPct}% markup.` : "."),
        new_category: sel!.category as string,
        cost_change: over,
        price_change: price,
      })
      .select("id")
      .single();
    if (error) go(projectId, "selections", error.message);
    coId = (co as { id: string }).id;
  }
  const { error } = await supabase.from("selections").update({ status: "approved", change_order_id: coId }).eq("id", id);
  if (error) go(projectId, "selections", error.message);
  if (coId) redirect(`/projects/${projectId}/change-orders/${coId}`);
  go(projectId, "selections");
}

export async function reopenSelection(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("selections").update({ status: "chosen" }).eq("id", text(fd, "id")!).eq("status", "approved");
  go(pid(fd), "selections", error?.message);
}

export async function deleteSelection(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("selections").delete().eq("id", text(fd, "id")!);
  go(pid(fd), "selections", error?.message);
}
