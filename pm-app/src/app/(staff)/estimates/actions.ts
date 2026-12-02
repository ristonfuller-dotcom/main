"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { toNumber } from "@/lib/estimate-math";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import type { EstimateLine } from "@/lib/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createEstimate(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id");
  if (!projectId) return;
  const supabase = await createClient();
  const { data: settings } = await supabase.from("company_settings").select("default_terms").single();
  const { data, error } = await supabase
    .from("estimates")
    .insert({ project_id: projectId, title: "Estimate", terms: settings?.default_terms ?? null })
    .select("id")
    .single();
  if (error) redirect(`/projects/${projectId}?error=${encodeURIComponent(error.message)}`);
  // A project with an estimate going out is at least Bidding.
  await supabase.from("projects").update({ status: "bidding" }).eq("id", projectId).eq("status", "lead");
  revalidatePath(`/projects/${projectId}`);
  redirect(`/estimates/${data.id}`);
}

export type LineInput = Omit<EstimateLine, "estimate_id" | "sort">;

export type SaveEstimateInput = {
  estimateId: string;
  title: string;
  scope: string;
  terms: string;
  lines: LineInput[];
};

function cleanLine(l: LineInput, estimateId: string, sort: number) {
  if (!UUID.test(l.id)) throw new Error("Bad line id");
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  return {
    id: l.id,
    estimate_id: estimateId,
    sort,
    group_name: str(l.group_name),
    catalog_item_id: str(l.catalog_item_id),
    cost_code_id: str(l.cost_code_id),
    cost_type_id: str(l.cost_type_id),
    name: str(l.name) ?? "Item",
    description: str(l.description),
    quantity: toNumber(l.quantity, 0),
    unit: str(l.unit) ?? "ea",
    unit_cost: Math.max(0, toNumber(l.unit_cost, 0)),
    markup_pct: toNumber(l.markup_pct, 0),
    taxable: !!l.taxable,
    is_optional: !!l.is_optional,
    is_selected: l.is_optional ? !!l.is_selected : true,
    is_allowance: !!l.is_allowance,
  };
}

export async function saveEstimate(input: SaveEstimateInput): Promise<{ ok: true } | { error: string }> {
  await requireStaff();
  const supabase = await createClient();
  const { data: est } = await supabase
    .from("estimates")
    .select("id, status, project_id")
    .eq("id", input.estimateId)
    .maybeSingle();
  if (!est) return { error: "Estimate not found." };
  if (est.status !== "draft") return { error: "Only a draft can be edited. Move it back to draft first." };

  let rows;
  try {
    rows = input.lines.map((l, i) => cleanLine(l, est.id, i));
  } catch (e) {
    return { error: (e as Error).message };
  }

  const { error: headErr } = await supabase
    .from("estimates")
    .update({
      title: input.title.trim() || "Estimate",
      scope: input.scope.trim() || null,
      terms: input.terms.trim() || null,
    })
    .eq("id", est.id);
  if (headErr) return { error: headErr.message };

  const keep = rows.map((r) => r.id);
  let del = supabase.from("estimate_lines").delete().eq("estimate_id", est.id);
  if (keep.length) del = del.not("id", "in", `(${keep.join(",")})`);
  const { error: delErr } = await del;
  if (delErr) return { error: delErr.message };

  if (rows.length) {
    const { error: upErr } = await supabase.from("estimate_lines").upsert(rows, { onConflict: "id" });
    if (upErr) return { error: upErr.message };
  }

  revalidatePath(`/estimates/${est.id}`);
  revalidatePath(`/projects/${est.project_id}`);
  return { ok: true };
}

async function estimateOr404(id: string | null) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("estimates")
    .select("*")
    .eq("id", id ?? "")
    .maybeSingle();
  if (!data) redirect("/projects");
  return { supabase, est: data };
}

function done(id: string, error?: string, extra = ""): never {
  revalidatePath(`/estimates/${id}`);
  redirect(`/estimates/${id}${error ? `?error=${encodeURIComponent(error)}` : extra}`);
}

export async function sendEstimate(fd: FormData) {
  await requireStaff();
  const { supabase, est } = await estimateOr404(text(fd, "id"));
  const { count } = await supabase
    .from("estimate_lines")
    .select("id", { count: "exact", head: true })
    .eq("estimate_id", est.id);
  if (!count) done(est.id, "Add at least one line before sending.");
  const { data: project } = await supabase
    .from("projects")
    .select("client_id, signed_estimate_id")
    .eq("id", est.project_id)
    .single();
  if (!project?.client_id) done(est.id, "Pick a client for this project before sending.");
  if (project?.signed_estimate_id) done(est.id, "This project already has a signed estimate.");
  const { error } = await supabase
    .from("estimates")
    .update({ status: "sent", sent_at: new Date().toISOString(), declined_at: null, decline_reason: null })
    .eq("id", est.id)
    .eq("status", "draft");
  revalidatePath(`/projects/${est.project_id}`);
  done(est.id, error?.message, "?sent=1");
}

export async function backToDraft(fd: FormData) {
  await requireStaff();
  const { supabase, est } = await estimateOr404(text(fd, "id"));
  const { error } = await supabase
    .from("estimates")
    .update({ status: "draft" })
    .eq("id", est.id)
    .in("status", ["sent", "viewed", "declined"]);
  revalidatePath(`/projects/${est.project_id}`);
  done(est.id, error?.message);
}

export async function copyEstimate(fd: FormData) {
  await requireStaff();
  const { supabase, est } = await estimateOr404(text(fd, "id"));
  const { data: copy, error } = await supabase
    .from("estimates")
    .insert({ project_id: est.project_id, title: est.title, scope: est.scope, terms: est.terms })
    .select("id")
    .single();
  if (error) done(est.id, error.message);
  const { data: lines } = await supabase.from("estimate_lines").select("*").eq("estimate_id", est.id);
  if (lines?.length) {
    const { error: lineErr } = await supabase.from("estimate_lines").insert(
      lines.map((l) => {
        const { id: _id, ...rest } = l as EstimateLine;
        void _id;
        return { ...rest, estimate_id: copy.id, is_selected: true };
      }),
    );
    if (lineErr) done(copy.id, lineErr.message);
  }
  revalidatePath(`/projects/${est.project_id}`);
  redirect(`/estimates/${copy.id}`);
}

export async function deleteEstimate(fd: FormData) {
  await requireStaff();
  const { supabase, est } = await estimateOr404(text(fd, "id"));
  const { error } = await supabase.from("estimates").delete().eq("id", est.id);
  if (error) done(est.id, error.message);
  revalidatePath(`/projects/${est.project_id}`);
  redirect(`/projects/${est.project_id}`);
}

export async function signInPerson(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  const name = text(fd, "signer_name");
  if (!id) return;
  if (!name) done(id, "Type the client's name as they signed.");
  const h = await headers();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_estimate", {
    p_estimate_id: id,
    p_signer_name: name,
    p_selected_optional: fd.getAll("opt").map(String),
    p_ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    p_user_agent: h.get("user-agent"),
  });
  revalidatePath("/projects");
  done(id, error?.message, "?signed=1");
}

export async function declineForClient(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("decline_estimate", { p_estimate_id: id, p_reason: text(fd, "reason") });
  done(id, error?.message);
}

export async function approveInHouse(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("approve_estimate_internal", { p_estimate_id: id });
  revalidatePath("/projects");
  done(id, error?.message, "?signed=1");
}
