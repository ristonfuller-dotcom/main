"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireClient } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { emailOwner, emailStaffOwners } from "@/lib/notify";
import { ownerContractPdf, pdfName } from "@/lib/contract-pdf";
import { requestOrigin } from "@/lib/origin";
import { loadOwnerWarranties } from "@/lib/owner-warranty";
import { loadOwnerContract } from "@/lib/owner-contract";
import type { OwnerContract } from "@/lib/owner-portal";
import { emailSubPart } from "@/lib/sub-emails";
import { signedFrom } from "@/lib/signature";

type DB = Awaited<ReturnType<typeof createClient>>;

const clientIp = (h: Headers) => h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip");

/** Email the staff Owners about something the building owner did to a change order. */
async function tellStaff(
  supabase: DB,
  kind: string,
  coId: string,
  write: (co: { number: number; title: string }, job: string) => { subject: string; body: string },
) {
  const { data: list } = await supabase.rpc("client_change_orders");
  const co = ((list as { id: string; project_id: string; number: number; title: string }[] | null) ?? []).find((c) => c.id === coId);
  if (!co) return;
  const { data: p } = await supabase.from("projects").select("name").eq("id", co.project_id).maybeSingle();
  const m = write(co, (p?.name as string) ?? "Job");
  await emailStaffOwners({ kind, projectId: co.project_id, subject: m.subject, body: m.body });
}

export async function clientSign(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const name = text(fd, "signer_name");
  const back = (msg: string): never => redirect(`/portal/estimates/${id}?error=${encodeURIComponent(msg)}`);
  if (!name) back("Type your full name to sign.");
  if (!bool(fd, "agree")) back("Tick the box to agree to the proposal and terms.");

  const h = await headers();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_estimate", {
    p_estimate_id: id,
    p_signer_name: name,
    p_selected_optional: fd.getAll("opt").map(String),
    p_ip: clientIp(h),
    p_user_agent: h.get("user-agent"),
  });
  if (error) back(error.message);
  revalidatePath("/portal");
  redirect(`/portal/estimates/${id}?signed=1`);
}

export async function clientDecline(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("decline_estimate", { p_estimate_id: id, p_reason: text(fd, "reason") });
  if (error) redirect(`/portal/estimates/${id}?error=${encodeURIComponent(error.message)}`);
  revalidatePath("/portal");
  redirect(`/portal/estimates/${id}`);
}

export async function clientApproveChangeOrder(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const back = (q: string): never => redirect(`/portal/change-orders/${id}?${q}`);
  const name = text(fd, "signer_name");
  if (!name) back(`error=${encodeURIComponent("Type your full name to approve.")}`);
  if (!bool(fd, "agree")) back(`error=${encodeURIComponent("Tick the box to agree to the change.")}`);
  const supabase = await createClient();
  const h = await headers();
  const { error } = await supabase.rpc("client_approve_change_order", {
    p_id: id,
    p_name: name,
    p_ip: clientIp(h),
    p_user_agent: h.get("user-agent"),
  });
  if (error) back(`error=${encodeURIComponent(error.message)}`);
  await tellStaff(supabase, "owner_co_approved", id, (co, job) => ({
    subject: `${job} - owner approved change order #${co.number}`,
    body: `${name} approved change order #${co.number} (${co.title}) for ${job} in the owner portal.`,
  }));
  await emailSubPart(id!, await requestOrigin());
  revalidatePath("/portal");
  back("approved=1");
}

export async function clientDeclineChangeOrder(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const reason = text(fd, "reason") ?? "";
  const { error } = await supabase.rpc("decline_change_order", { p_id: id, p_reason: reason });
  if (!error) {
    await tellStaff(supabase, "owner_co_declined", id, (co, job) => ({
      subject: `${job} - owner declined change order #${co.number}`,
      body: `The owner declined change order #${co.number} (${co.title}) for ${job}.${reason ? `\n\nTheir reason: ${reason}` : ""}`,
    }));
  }
  revalidatePath("/portal");
  redirect(`/portal/change-orders/${id}${error ? `?error=${encodeURIComponent(error.message)}` : ""}`);
}

export async function clientChooseSelection(fd: FormData) {
  await requireClient();
  const projectId = text(fd, "project_id");
  if (!projectId) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("choose_selection", {
    p_selection_id: text(fd, "selection_id"),
    p_option_id: text(fd, "option_id"),
    p_notes: text(fd, "notes") ?? "",
  });
  revalidatePath(`/portal/selections/${projectId}`);
  redirect(`/portal/selections/${projectId}${error ? `?error=${encodeURIComponent(error.message)}` : "?saved=1"}`);
}

/** The owner signs their owner contract. Both sides get the signed copy by email. */
export async function clientSignOwnerContract(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const back = (q: string): never => redirect(`/portal/contract/${id}?${q}`);
  const name = text(fd, "signer_name");
  const seen = text(fd, "seen");
  if (!name) back(`error=${encodeURIComponent("Type your full name to sign.")}`);
  if (!bool(fd, "agree")) back(`error=${encodeURIComponent("Tick the box to agree to the contract.")}`);
  if (!seen) back(`error=${encodeURIComponent("Reload this page, read the contract, then sign.")}`);
  const from = await signedFrom();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_owner_contract", {
    p_id: id, p_name: name, p_ip: from.ip, p_user_agent: from.userAgent, p_title: text(fd, "signer_title"), p_seen: seen,
  });
  if (error) back(`error=${encodeURIComponent(error.message)}`);
  const { data: c } = await supabase.from("owner_contracts").select("*").eq("id", id).maybeSingle();
  const view = c ? await loadOwnerContract(supabase, c as OwnerContract) : null;
  if (view) {
    const job = view.doc.job?.name ?? "the job";
    const attachments = [{ filename: pdfName("Signed contract", view.doc.job?.name), data: ownerContractPdf(view) }];
    await emailOwner(
      {
        kind: "owner_contract_copy",
        projectId: view.project_id,
        subject: `Your signed contract for ${job}`,
        body: `Thank you for signing. Your copy of the contract for ${job} is attached. It's also in your owner portal any time.`,
        linkPath: `/portal/contract/${id}`,
        dedupeKey: `owner_contract_copy:${id}`,
        attachments,
      },
      await requestOrigin(),
    );
    await emailStaffOwners({
      kind: "owner_contract_signed",
      projectId: view.project_id,
      subject: `${job} - owner signed the contract`,
      body: `${name} signed the owner contract for ${job} in the owner portal. The job's contract price is set. The signed copy is attached.`,
      attachments,
    });
  }
  revalidatePath("/portal");
  back("signed=1");
}

/** The owner asks a question, or for a change that staff price as a change order. */
export async function clientAsk(fd: FormData) {
  const me = await requireClient();
  const projectId = text(fd, "project_id");
  const kind = text(fd, "kind") === "change" ? "change" : "question";
  const title = text(fd, "title");
  const back = (q: string): never => redirect(`/portal/ask?${q}`);
  const fail = (msg: string): never => back(`error=${encodeURIComponent(msg)}&kind=${kind}${projectId ? `&job=${projectId}` : ""}`);
  if (!projectId) fail("Pick the job.");
  if (!title) fail("Say in a few words what you'd like to ask.");
  const details = text(fd, "details");
  const supabase = await createClient();
  const { error } = await supabase.from("owner_requests").insert({ project_id: projectId, kind, title, details, created_by: me.id });
  if (error) fail(error.message);
  const { data: p } = await supabase.from("projects").select("name").eq("id", projectId!).maybeSingle();
  const job = (p?.name as string | undefined) ?? "the job";
  await emailStaffOwners({
    kind: "owner_request",
    projectId: projectId!,
    subject: `${job} - owner ${kind === "change" ? "asked for a change" : "has a question"}: ${title}`,
    body: `The owner ${kind === "change" ? "asked for a change" : "asked a question"} on ${job} in the owner portal:\n\n${title}${details ? `\n\n${details}` : ""}\n\n${
      kind === "change" ? "Turn it into a change order" : "Answer it"
    } on the job's Owner portal page.`,
  });
  revalidatePath("/portal/ask");
  back(`asked=${kind}`);
}

const walkBack = (q: string): never => {
  revalidatePath("/portal", "layout");
  redirect(`/portal/walk-through?${q}`);
};

/** The owner puts something on the walk-through list. Staff hear about it once a day at most. */
export async function clientAddWalkthrough(fd: FormData) {
  await requireClient();
  const projectId = text(fd, "project_id");
  const titles = (text(fd, "titles") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const supabase = await createClient();
  const { error } = await supabase.rpc("owner_add_walkthrough", { p_project: projectId, p_titles: titles, p_location: text(fd, "location") });
  if (error) walkBack(`error=${encodeURIComponent(error.message)}`);
  const { data: p } = await supabase.from("projects").select("name").eq("id", projectId!).maybeSingle();
  await emailStaffOwners({
    kind: "owner_walkthrough_added",
    projectId: projectId!,
    subject: `${p?.name ?? "Job"} - the owner added to the walk-through list`,
    body: `New on the walk-through list for ${p?.name ?? "the job"}:\n\n${titles.join("\n")}\n\nAnything else they add today is on the job's Owner portal page.`,
    dedupeKey: `owner_walkthrough_added:${projectId}:${todayLocal()}`,
  });
  walkBack("done=added");
}

/** Marked fixed, but the owner says it isn't right yet. */
export async function clientReopenWalkthrough(fd: FormData) {
  await requireClient();
  const supabase = await createClient();
  const { error } = await supabase.rpc("owner_reopen_walkthrough_item", { p_id: text(fd, "id"), p_note: text(fd, "note") });
  walkBack(error ? `error=${encodeURIComponent(error.message)}` : "done=reopened");
}

export async function clientSignWalkthrough(fd: FormData) {
  await requireClient();
  const projectId = text(fd, "project_id");
  const name = text(fd, "signer_name");
  if (!name) walkBack(`error=${encodeURIComponent("Type your full name to sign.")}`);
  if (!bool(fd, "agree")) walkBack(`error=${encodeURIComponent("Tick the box to say everything is finished.")}`);
  const from = await signedFrom();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_owner_walkthrough", { p_project: projectId, p_name: name, p_ip: from.ip, p_user_agent: from.userAgent });
  if (error) walkBack(`error=${encodeURIComponent(error.message)}`);
  const { data: p } = await supabase.from("projects").select("name").eq("id", projectId!).maybeSingle();
  await emailStaffOwners({
    kind: "owner_walkthrough_signed",
    projectId: projectId!,
    subject: `${p?.name ?? "Job"} - walk-through list signed off`,
    body: `${name} signed off on the walk-through list for ${p?.name ?? "the job"}. Everything on it is finished.`,
  });
  walkBack("done=signed");
}

/** A buyer reports a warranty problem. It lands on the job's Warranty tab as a repair. */
export async function clientReportProblem(fd: FormData) {
  await requireClient();
  const title = text(fd, "title");
  const location = text(fd, "location");
  const details = text(fd, "details");
  const saleId = text(fd, "sale_id");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_report_problem", { p_sale: saleId, p_title: title, p_location: location, p_details: details });
  if (error) redirect(`/portal/warranty?error=${encodeURIComponent(error.message)}`);
  const w = (await loadOwnerWarranties()).find((x) => x.id === saleId);
  const where = [w?.job, w?.unit].filter(Boolean).join(", ") || "a building you sold";
  await emailStaffOwners({
    kind: "owner_warranty_report",
    projectId: data as unknown as string,
    subject: `${where} - warranty problem: ${title}`,
    body: `The buyer reported a problem at ${where}:\n\n${title}${location ? `\nWhere: ${location}` : ""}${details ? `\n\n${details}` : ""}\n\nIt's on the job's Warranty tab. Pick who fixes it there.`,
  });
  revalidatePath("/portal/warranty");
  redirect("/portal/warranty?sent=1");
}
