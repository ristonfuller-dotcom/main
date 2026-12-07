"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { loadBudget } from "@/lib/budget";
import { round2 } from "@/lib/estimate-math";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { todayLocal } from "@/lib/format";

function back(projectId: string, drawId: string | null, error?: string): never {
  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/draws`);
  const base = drawId ? `/projects/${projectId}/draws/${drawId}` : `/projects/${projectId}/draws`;
  redirect(error ? `${base}?error=${encodeURIComponent(error)}` : base);
}

export async function createDraw(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("lender, clients(name)").eq("id", projectId).single();
  const budget = await loadBudget(supabase, projectId);
  const lines = budget.rows.filter((r) => r.id);
  if (!lines.length) back(projectId, null, "Set up a budget first. Draws are requested against budget lines.");

  const payer = (project?.lender as string | null) ?? ((project?.clients as { name?: string } | null)?.name ?? null);
  const { data: draw, error } = await supabase
    .from("draws")
    .insert({ project_id: projectId, payer })
    .select("id")
    .single();
  if (error) back(projectId, null, error.message);

  // Start each line at what's been spent but not yet drawn.
  const { error: lineErr } = await supabase.from("draw_lines").insert(
    lines.map((r) => ({ draw_id: draw.id, budget_line_id: r.id, amount: Math.max(0, round2(r.actual - r.drawn)) })),
  );
  if (lineErr) back(projectId, draw.id, lineErr.message);
  back(projectId, draw.id);
}

export async function saveDraw(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const drawId = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase
    .from("draws")
    .update({
      payer: text(fd, "payer"),
      draw_date: text(fd, "draw_date"),
      period_end: text(fd, "period_end"),
      retainage_pct: Math.max(0, num(fd, "retainage_pct")),
      notes: text(fd, "notes"),
    })
    .eq("id", drawId);
  if (error) back(projectId, drawId, error.message);

  const { data: draw } = await supabase.from("draws").select("status").eq("id", drawId).single();
  if (draw?.status === "draft") {
    const rows = [...fd.entries()]
      .filter(([k]) => k.startsWith("amt_"))
      .map(([k, v]) => ({ draw_id: drawId, budget_line_id: k.slice(4), amount: round2(Number(String(v).replace(/[$,]/g, "")) || 0) }));
    if (rows.length) {
      const { error: e2 } = await supabase.from("draw_lines").upsert(rows, { onConflict: "draw_id,budget_line_id" });
      if (e2) back(projectId, drawId, e2.message);
    }
  }
  back(projectId, drawId);
}

export async function setDrawStatus(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const drawId = text(fd, "id")!;
  const to = text(fd, "to");
  const supabase = await createClient();
  const { data: draw } = await supabase.from("draws").select("status").eq("id", drawId).single();
  const from = draw?.status as string;
  const allowed: Record<string, string[]> = {
    submitted: ["draft"],
    funded: ["submitted"],
    draft: ["submitted", "void"],
    void: ["draft", "submitted"],
  };
  if (!to || !allowed[to]?.includes(from)) back(projectId, drawId, `A ${from} draw can't be marked ${to}.`);

  const patch: Record<string, unknown> = { status: to };
  if (to === "submitted") patch.submitted_at = new Date().toISOString();
  if (to === "funded") {
    patch.funded_amount = num(fd, "funded_amount");
    patch.funded_date = text(fd, "funded_date") ?? todayLocal();
  }
  if (to === "draft") {
    patch.funded_amount = null;
    patch.funded_date = null;
  }
  const { error } = await supabase.from("draws").update(patch).eq("id", drawId);
  back(projectId, drawId, error?.message);
}

export async function deleteDraw(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const drawId = text(fd, "id")!;
  const supabase = await createClient();
  const { data: draw } = await supabase.from("draws").select("status").eq("id", drawId).single();
  if (draw?.status !== "draft") back(projectId, drawId, "Only a draft draw can be deleted. Void it instead.");
  const { error } = await supabase.from("draws").delete().eq("id", drawId);
  back(projectId, error ? drawId : null, error?.message);
}
