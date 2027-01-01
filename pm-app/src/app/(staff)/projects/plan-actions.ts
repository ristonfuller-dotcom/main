"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requireOwner, requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { aiEnabled } from "@/lib/ai-writeup";
import { createClient } from "@/lib/supabase/server";
import { storedFileBlob } from "@/lib/files";
import { runPlanRead, startPlanRead } from "@/lib/plan-reader";
import { makePackages, type Made, type PlanPick } from "@/lib/plan-make";
import { MAX_PAST_ITEMS } from "@/lib/plan-history";
import type { PlanResult } from "@/lib/plan-scopes";
import { loadEarlierPackages } from "@/lib/bid-package";
import { startingScope } from "@/lib/scope-start";

const go = (path: string, msg?: { error?: string; ok?: string }): never => {
  revalidatePath(path);
  const q = msg?.error ? `?error=${encodeURIComponent(msg.error)}` : msg?.ok ? `?ok=${encodeURIComponent(msg.ok)}` : "";
  redirect(`${path}${q}`);
};
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Owner only, because each reading costs money. */
export async function readPlans(fd: FormData) {
  const me = await requireOwner();
  const projectId = text(fd, "project_id")!;
  const path = `/projects/${projectId}/scopes/from-plans`;
  if (!aiEnabled()) go(path, { error: "Reading plans needs the Anthropic API key." });
  const ids = fd.getAll("doc_ids").map(String).filter(Boolean);
  if (!ids.length) go(path, { error: "Tick the plans to read." });
  const supabase = await createClient();
  const [{ data: project }, { data: docs }] = await Promise.all([
    supabase.from("projects").select("id, name").eq("id", projectId).maybeSingle(),
    supabase.from("documents").select("id, file_name, content_type, storage_path").eq("project_id", projectId).eq("doc_kind", "bid_doc").eq("content_type", "application/pdf").in("id", ids).order("created_at"),
  ]);
  if (!project || !docs?.length) go(path, { error: "Those plans aren't on this job anymore." });
  let files: File[] = [];
  try {
    files = await Promise.all(docs!.map((d) => storedFileBlob(supabase, d.storage_path as string, d.file_name as string, "application/pdf")));
  } catch {
    go(path, { error: "One of those files is missing. Upload it again." });
  }
  const started = await startPlanRead(me.id, projectId, docs!.map((d) => ({ id: d.id as string, name: d.file_name as string })));
  if (!started.ok) return go(path, { error: started.reason });
  after(() => runPlanRead(started, project!.name as string, files));
  go(path);
}

/** Save the ticked trades as draft packages, with the lines as edited on the page. */
export async function makeFromPlans(fd: FormData) {
  const me = await requireStaff();
  const projectId = text(fd, "project_id")!;
  const readId = text(fd, "read_id")!;
  const path = `/projects/${projectId}/scopes/from-plans`;
  const supabase = await createClient();
  const { data: read } = await supabase.from("plan_reads").select("result").eq("id", readId).eq("project_id", projectId).eq("status", "ready").maybeSingle();
  if (!read) go(path, { error: "Those drafts are gone. Read the plans again." });
  const line = (k: string) => (text(fd, k) ?? "").replace(/\s+/g, " ").slice(0, 1000);
  const sizes = line("sizes");
  const earlier = await loadEarlierPackages(supabase, projectId);
  const picks: PlanPick[] = [];
  (read!.result as PlanResult).trades.forEach((t, ti) => {
    if (fd.get(`t_${ti}`) !== "on") return;
    const items: string[] = [];
    t.items.forEach((_, i) => {
      const said = line(`x_${ti}_${i}`);
      if (fd.get(`i_${ti}_${i}`) !== "on" || !said) return;
      items.push(said);
    });
    const gaps = t.gaps.flatMap((_, i) => (fd.get(`g_${ti}_${i}`) === "on" ? [line(`y_${ti}_${i}`)] : [])).filter(Boolean);
    const past = Array.from({ length: MAX_PAST_ITEMS }, (_, i) => (fd.get(`p_${ti}_${i}`) === "on" ? line(`q_${ti}_${i}`) : "")).filter(Boolean);
    picks.push({ trade: t.trade, title: t.title, summary: line(`s_${ti}`), items, gaps, past, provided: startingScope(t.trade, earlier).provided, notes: line(`n_${ti}`), sizes });
  });
  if (!picks.length) go(path, { error: "Tick at least one trade." });
  const empty = picks.find((p) => !p.items.length && !p.gaps.length && !p.past?.length);
  if (empty) go(path, { error: `${empty.title} has nothing ticked under it. Tick a line, or untick the trade.` });
  let made: Made | null = null;
  try {
    made = await makePackages(me.id, projectId, readId, picks, { bidDue: text(fd, "bid_due"), invite: fd.get("invite_matching") === "on" });
  } catch (e) {
    go(path, { error: (e as Error).message });
  }
  const m = made!;
  const said = [
    m.added.length ? `Added ${many(m.added.length, "draft package")}.` : "",
    m.joined.length ? `Added the plan items to ${many(m.joined.length, "draft")} you already had (${m.joined.join(", ")}).` : "",
    m.skipped.length ? `Left alone: ${m.skipped.join(", ")} (already added or out for bids).` : "",
    m.invited ? `Lined up ${many(m.invited, "sub")} by trade.` : "",
    "Nothing is sent. Check each one, then press Review and send.",
  ];
  revalidatePath(path);
  go(`/projects/${projectId}/scopes`, { ok: said.filter(Boolean).join(" ") });
}
