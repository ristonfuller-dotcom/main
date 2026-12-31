"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireClient } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { emailStaffOwners } from "@/lib/notify";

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

/** The owner signs their owner contract. */
export async function clientSignOwnerContract(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const back = (q: string): never => redirect(`/portal/contract/${id}?${q}`);
  const name = text(fd, "signer_name");
  if (!name) back(`error=${encodeURIComponent("Type your full name to sign.")}`);
  if (!bool(fd, "agree")) back(`error=${encodeURIComponent("Tick the box to agree to the contract.")}`);
  const h = await headers();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_owner_contract", { p_id: id, p_name: name, p_ip: clientIp(h), p_user_agent: h.get("user-agent") });
  if (error) back(`error=${encodeURIComponent(error.message)}`);
  const { data: c } = await supabase.from("owner_contracts").select("project_id").eq("id", id).maybeSingle();
  if (c) {
    const { data: p } = await supabase.from("projects").select("name").eq("id", c.project_id as string).maybeSingle();
    await emailStaffOwners({
      kind: "owner_contract_signed",
      projectId: c.project_id as string,
      subject: `${p?.name ?? "Job"} - owner signed the contract`,
      body: `${name} signed the owner contract for ${p?.name ?? "the job"} in the owner portal. The job's contract price is set.`,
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
