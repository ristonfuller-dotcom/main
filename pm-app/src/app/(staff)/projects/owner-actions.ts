"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { attachOwnerFile, MAX_PLAN_BYTES, pickedFiles } from "@/lib/files";
import { emailOwner } from "@/lib/notify";
import { requestOrigin } from "@/lib/origin";
import { money } from "@/lib/format";
import { KIND_LABEL, type OwnerContractKind } from "@/lib/owner-portal";

const back = (projectId: string, page: "owner" | "owner/contract", q = ""): never => {
  revalidatePath(`/projects/${projectId}/owner`);
  revalidatePath(`/projects/${projectId}/owner/contract`);
  revalidatePath(`/projects/${projectId}`);
  redirect(`/projects/${projectId}/${page}${q ? `?${q}` : ""}`);
};
const err = (m: string) => `error=${encodeURIComponent(m)}`;

function contractFields(fd: FormData) {
  const k = text(fd, "kind");
  const kind: OwnerContractKind = k === "cost_plus" || k === "gmp" ? k : "fixed_price";
  const fee = text(fd, "fee_percent");
  return {
    kind,
    amount: Math.max(0, num(fd, "amount")),
    fee_percent: kind === "fixed_price" || fee == null ? null : Number(fee.replace(/[%,\s]/g, "")) || 0,
    scope_of_work: text(fd, "scope_of_work"),
    exclusions: text(fd, "exclusions"),
    payment_terms: text(fd, "payment_terms"),
    start_date: text(fd, "start_date"),
    finish_date: text(fd, "finish_date"),
    special_terms: text(fd, "special_terms"),
    terms: text(fd, "terms"),
  };
}

/** Create or update the job's owner contract (only while it's not signed). */
export async function saveOwnerContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id");
  const f = contractFields(fd);
  if (f.kind !== "cost_plus" && !(f.amount > 0)) back(projectId, "owner/contract", err("Enter the contract amount."));
  const supabase = await createClient();
  if (id) {
    const { error } = await supabase.from("owner_contracts").update(f).eq("id", id);
    if (error) back(projectId, "owner/contract", err(error.message));
  } else {
    // A blank terms box on a new contract takes the standard terms from Settings.
    const { terms, ...rest } = f;
    const { error } = await supabase.from("owner_contracts").insert({ ...rest, ...(terms ? { terms } : {}), project_id: projectId });
    if (error) back(projectId, "owner/contract", err(error.message.includes("owner_contracts_project_id_key") ? "This job already has an owner contract." : error.message));
  }
  back(projectId, "owner/contract", "saved=1");
}

/** Send it to the owner's portal and email them. */
export async function sendOwnerContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("name, client_id").eq("id", projectId).maybeSingle();
  if (!project?.client_id) back(projectId, "owner/contract", err("Pick the owner on the job first (Overview > Edit details), so they can see it."));
  const { data: c, error } = await supabase
    .from("owner_contracts")
    .update({ sent_at: new Date().toISOString() })
    .eq("id", id)
    .is("signed_at", null)
    .select("kind, amount")
    .maybeSingle();
  if (error || !c) back(projectId, "owner/contract", err(error?.message ?? "Could not send."));
  const amount = Number(c!.amount) > 0 ? ` for ${money(c!.amount as number)}` : "";
  const mail = await emailOwner(
    {
      kind: "owner_contract",
      projectId,
      subject: `Your contract for ${project!.name} is ready to sign`,
      body: `Your construction contract for ${project!.name} (${KIND_LABEL[c!.kind as OwnerContractKind].toLowerCase()}${amount}) is ready. Please read it and sign it online.`,
      linkPath: `/portal/contract/${id}`,
    },
    await requestOrigin(),
  );
  back(projectId, "owner/contract", `sent=${mail.status}`);
}

/** Take it back out of the portal (only before it's signed) to fix something. */
export async function unsendOwnerContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("owner_contracts").update({ sent_at: null }).eq("id", text(fd, "id")!).is("signed_at", null);
  back(projectId, "owner/contract", error ? err(error.message) : "");
}

export async function deleteOwnerContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("owner_contracts").delete().eq("id", text(fd, "id")!).is("signed_at", null);
  back(projectId, "owner", error ? err(error.message) : "");
}

/** The owner signed a paper copy: record it so the job's price is set. */
export async function recordOwnerPaperSignature(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const name = text(fd, "signed_name");
  if (!name) back(projectId, "owner/contract", err("Type the name of the person who signed."));
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_owner_contract", { p_id: text(fd, "id")!, p_name: name, p_ip: null, p_user_agent: null });
  back(projectId, "owner/contract", error ? err(error.message) : "signed=1");
}

/** Upload files for the owner to see in their portal. */
export async function uploadOwnerFiles(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  try {
    const files = pickedFiles(fd, "files", MAX_PLAN_BYTES);
    if (!files.length) back(projectId, "owner", err("Pick a file first."));
    for (const f of files) await attachOwnerFile(supabase, f, projectId);
  } catch (e) {
    if ((e as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) throw e;
    back(projectId, "owner", err((e as Error).message));
  }
  back(projectId, "owner", "shared=1#files");
}

/** Show or hide one file (or daily log photo) in the owner's portal. */
export async function setFileShared(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase
    .from("documents")
    .update({ shared_with_client: text(fd, "share") === "1" })
    .eq("id", text(fd, "doc_id")!)
    .eq("project_id", projectId);
  back(projectId, "owner", error ? err(error.message) : "");
}

/** Turn an owner's "Ask for a change" into a draft change order. */
export async function requestToChangeOrder(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const reqId = text(fd, "request_id")!;
  const supabase = await createClient();
  const { data: r } = await supabase.from("owner_requests").select("title, details, change_order_id").eq("id", reqId).maybeSingle();
  if (!r) back(projectId, "owner", err("Request not found."));
  if (r!.change_order_id) redirect(`/projects/${projectId}/change-orders/${r!.change_order_id}`);
  const { data: co, error } = await supabase
    .from("change_orders")
    .insert({ project_id: projectId, title: r!.title, description: r!.details, owner_request_id: reqId })
    .select("id")
    .single();
  if (error || !co) back(projectId, "owner", err(error?.message ?? "Could not make the change order."));
  await supabase.from("owner_requests").update({ status: "done", change_order_id: co!.id }).eq("id", reqId);
  revalidatePath(`/projects/${projectId}/owner`);
  redirect(`/projects/${projectId}/change-orders/${co!.id}`);
}

/** Close an owner request without a change order (answered another way). */
export async function closeOwnerRequest(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase
    .from("owner_requests")
    .update({ status: "done", staff_note: text(fd, "staff_note") })
    .eq("id", text(fd, "request_id")!);
  back(projectId, "owner", error ? err(error.message) : "");
}
