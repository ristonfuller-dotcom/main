"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { NEEDS_OUR_SIGNATURE, ourSignature, signedFrom } from "@/lib/signature";
import { attachContractScan, attachOwnerFile, MAX_PLAN_BYTES, pickedFile, pickedFiles } from "@/lib/files";
import { emailOwner } from "@/lib/notify";
import { requestOrigin } from "@/lib/origin";
import { date, money } from "@/lib/format";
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
    // Once it's in the owner's portal, a new version needs our signature and a word to them.
    const { data: before } = await supabase.from("owner_contracts").select("sent_at").eq("id", id).maybeSingle();
    const ours = before?.sent_at ? await ourSignature(fd) : null;
    if (before?.sent_at && !ours) back(projectId, "owner/contract", `edit=1&${err(NEEDS_OUR_SIGNATURE)}`);
    const { error } = await supabase.from("owner_contracts").update({ ...f, ...ours }).eq("id", id);
    if (error) back(projectId, "owner/contract", err(error.message));
    if (before?.sent_at) {
      const { data: p } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
      const mail = await emailOwner(
        {
          kind: "owner_contract_changed",
          projectId,
          subject: `Your contract for ${p?.name ?? "your job"} changed`,
          body: `We updated your construction contract for ${p?.name ?? "your job"}. Please read the new version and sign it online. It replaces the one we sent before.`,
          linkPath: `/portal/contract/${id}`,
        },
        await requestOrigin(),
      );
      back(projectId, "owner/contract", `sent=${mail.status}`);
    }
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
  // "Email it again" keeps the signature that's already on it.
  const { data: now } = await supabase.from("owner_contracts").select("company_signed_at").eq("id", id).maybeSingle();
  const ours = now?.company_signed_at ? null : await ourSignature(fd);
  if (!now?.company_signed_at && !ours) back(projectId, "owner/contract", err(NEEDS_OUR_SIGNATURE));
  const { data: c, error } = await supabase
    .from("owner_contracts")
    .update({ ...ours, sent_at: new Date().toISOString() })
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
  let scan: File | null = null;
  try {
    scan = pickedFile(fd, "scan");
  } catch (e) {
    back(projectId, "owner/contract", err((e as Error).message));
  }
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_owner_contract", { p_id: id, p_name: name, p_title: text(fd, "signed_title"), p_ip: null, p_user_agent: null });
  if (error) back(projectId, "owner/contract", err(error.message));
  if (scan) await saveScan(projectId, id, scan);
  back(projectId, "owner/contract", "signed=1");
}

async function saveScan(projectId: string, id: string, scan: File) {
  try {
    await attachContractScan(await createClient(), scan, { project_id: projectId, owner_contract_id: id });
  } catch (e) {
    back(projectId, "owner/contract", err(`The scan didn't upload: ${(e as Error).message}`));
  }
}

/** Add the scan of an owner contract that was signed on paper. */
export async function addOwnerContractScan(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { data: c } = await supabase.from("owner_contracts").select("id, signed_how").eq("project_id", projectId).maybeSingle();
  if (c?.signed_how !== "paper") back(projectId, "owner/contract", err("Only a contract signed on paper takes a scan."));
  let scan: File | null = null;
  try {
    scan = pickedFile(fd, "scan");
  } catch (e) {
    back(projectId, "owner/contract", err((e as Error).message));
  }
  if (!scan) back(projectId, "owner/contract", err("Pick the scan first (PDF or photo)."));
  await saveScan(projectId, c!.id as string, scan!);
  back(projectId, "owner/contract", "scan=1");
}

/** Our signature on an owner contract that went out without one. */
export async function signOwnerContractForCompany(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const ours = await ourSignature(fd);
  if (!ours) back(projectId, "owner/contract", err("Type your name and title to sign for the company."));
  const supabase = await createClient();
  const { error } = await supabase.from("owner_contracts").update(ours!).eq("project_id", projectId).is("company_signed_at", null);
  back(projectId, "owner/contract", error ? err(error.message) : "ours=1");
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

/** Answer an owner's question (or a change, without a change order) and email them the answer. No answer = just close it. */
export async function answerOwnerRequest(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const note = text(fd, "staff_note");
  const supabase = await createClient();
  const { data: r, error } = await supabase
    .from("owner_requests")
    .update({ status: "done", staff_note: note, answered_at: new Date().toISOString() })
    .eq("id", text(fd, "request_id")!)
    .eq("project_id", projectId)
    .eq("status", "open")
    .select("title")
    .maybeSingle();
  if (error || !r) back(projectId, "owner", err(error?.message ?? "That one is already closed."));
  if (!note) back(projectId, "owner", "done=closed");
  const mail = await emailOwner(
    {
      kind: "owner_answer",
      projectId,
      subject: `Answer: ${r!.title as string}`,
      body: `You asked: ${r!.title as string}\n\n${note}`,
      linkPath: "/portal/ask",
    },
    await requestOrigin(),
  );
  back(projectId, "owner", `done=${mail.status === "sent" ? "answered_emailed" : "answered"}`);
}

/** Send the owner the picked tasks with today's dates. Their copy only ever changes here. */
export async function updateOwnerSchedule(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const items = fd.getAll("task_ids").map(String).map((id) => ({ id, shown: fd.get(`show_${id}`) === "on", name: text(fd, `name_${id}`) }));
  if (!items.length) back(projectId, "owner", err("This job has no schedule yet."));
  const supabase = await createClient();
  // A name left as the task's own name keeps following the task.
  const { data: tasks } = await supabase.from("schedule_tasks").select("id, name").eq("project_id", projectId);
  const own = new Map((tasks ?? []).map((t) => [t.id as string, t.name as string]));
  const { error } = await supabase.rpc("share_owner_schedule", {
    p_project: projectId,
    p_items: items.map((i) => ({ ...i, name: i.name === own.get(i.id) ? null : i.name })),
  });
  if (error) back(projectId, "owner", err(error.message));
  let emailed = false;
  if (fd.get("email") === "on" && items.some((i) => i.shown)) {
    const { data: p } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
    const job = (p?.name as string | undefined) ?? "your job";
    const mail = await emailOwner(
      { kind: "owner_schedule", projectId, subject: `${job} - updated schedule`, body: `The schedule for ${job} has been updated.`, linkPath: "/portal/schedule" },
      await requestOrigin(),
    );
    emailed = mail.status === "sent";
  }
  revalidatePath(`/projects/${projectId}/schedule`);
  back(projectId, "owner", `done=${emailed ? "schedule_emailed" : "schedule"}`);
}

/** A short note for the owner, with photos. */
export async function postOwnerUpdate(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const body = text(fd, "body");
  if (!body) back(projectId, "owner", err("Write a line or two first."));
  const supabase = await createClient();
  let files: File[] = [];
  try {
    files = pickedFiles(fd, "photos", MAX_PLAN_BYTES);
  } catch (e) {
    back(projectId, "owner", err((e as Error).message));
  }
  if (files.some((f) => !f.type.startsWith("image/"))) back(projectId, "owner", err("Updates take photos only. Share other files under Photos and files."));
  const { data: u, error } = await supabase.from("owner_updates").insert({ project_id: projectId, body }).select("id").single();
  if (error || !u) back(projectId, "owner", err(error?.message ?? "Could not post."));
  try {
    for (const f of files) await attachOwnerFile(supabase, f, projectId, u!.id as string);
  } catch (e) {
    back(projectId, "owner", err(`The update is posted, but a photo didn't upload: ${(e as Error).message}`));
  }
  let emailed = false;
  if (fd.get("email") === "on") {
    const { data: p } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
    const mail = await emailOwner(
      {
        kind: "owner_update",
        projectId,
        subject: `${(p?.name as string | undefined) ?? "Your job"} - job update`,
        body: `${body}${files.length ? `\n\n${files.length} new photo${files.length === 1 ? "" : "s"} in your owner portal.` : ""}`,
        linkPath: "/portal",
      },
      await requestOrigin(),
    );
    emailed = mail.status === "sent";
  }
  back(projectId, "owner", `done=${emailed ? "update_emailed" : "update"}`);
}

/** Take an update back. Its photos stop being shared too. */
export async function deleteOwnerUpdate(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error: e1 } = await supabase.from("documents").update({ shared_with_client: false }).eq("owner_update_id", id).eq("project_id", projectId);
  const { error } = e1 ? { error: e1 } : await supabase.from("owner_updates").delete().eq("id", id).eq("project_id", projectId);
  back(projectId, "owner", error ? err(error.message) : "done=removed");
}

// ---------------------------------------------------------------------------
// Walk-through list. Its items are punch list to-dos with owner_shown set.
// ---------------------------------------------------------------------------
const walkDone = (projectId: string, error: { message: string } | null | undefined, done: string): never => {
  revalidatePath(`/projects/${projectId}/todos`);
  return back(projectId, "owner", error ? err(error.message) : `done=${done}#walk`);
};

async function emailWalk(projectId: string, subject: string, body: string) {
  const supabase = await createClient();
  const { data: p } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
  const job = (p?.name as string | undefined) ?? "your building";
  await emailOwner({ kind: "owner_walkthrough", projectId, subject: `${job} - ${subject}`, body, linkPath: "/portal/walk-through" }, await requestOrigin());
}

/** Let the owner see the list and add to it, or change the day. */
export async function openWalkthrough(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const walk_on = text(fd, "walk_on");
  const supabase = await createClient();
  const { data: was } = await supabase.from("owner_walkthroughs").select("project_id").eq("project_id", projectId).maybeSingle();
  const { error } = was
    ? await supabase.from("owner_walkthroughs").update({ walk_on }).eq("project_id", projectId)
    : await supabase.from("owner_walkthroughs").insert({ project_id: projectId, walk_on });
  if (!error && fd.get("email") === "on") {
    await emailWalk(
      projectId,
      "your walk-through list",
      `${walk_on ? `We'll walk the building with you on ${date(walk_on)}. ` : ""}Your walk-through list is open. It shows what's left to fix, and you can add anything you notice.`,
    );
  }
  walkDone(projectId, error, was ? "walk_date" : "walk_open");
}

/** Take the list out of the owner's portal. The items stay on the punch list. */
export async function closeWalkthrough(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const { error } = await (await createClient()).from("owner_walkthroughs").delete().eq("project_id", projectId);
  walkDone(projectId, error, "walk_closed");
}

export async function addWalkthroughItems(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const titles = (text(fd, "titles") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!titles.length) back(projectId, "owner", err("Type at least one item."));
  const { error } = await (await createClient()).from("todos").insert(
    titles.map((title) => ({
      project_id: projectId, kind: "punch", title, owner_shown: true,
      location: text(fd, "location"), assigned_sub_id: text(fd, "assigned_sub_id"),
    })),
  );
  walkDone(projectId, error, "walk_added");
}

/** One item: done or not, who fixes it, or on and off the owner's list. */
export async function changeWalkthroughItem(fd: FormData) {
  const me = await requireStaff();
  const projectId = text(fd, "project_id")!;
  const to = text(fd, "to");
  const f =
    to === "done" ? { done_at: new Date().toISOString(), done_by_name: me.full_name || me.email }
    : to === "open" ? { done_at: null, done_by_name: null }
    : to === "sub" ? { assigned_sub_id: text(fd, "assigned_sub_id") }
    : { owner_shown: to === "show" };
  const { error } = await (await createClient()).from("todos").update(f).eq("id", text(fd, "id")!).eq("project_id", projectId).eq("kind", "punch");
  walkDone(projectId, error, "walk_saved");
}

/** Everything is fixed: ask the owner to check it and sign off. */
export async function walkthroughReady(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { data: left } = await supabase.from("todos").select("id").eq("project_id", projectId).eq("owner_shown", true).is("done_at", null).limit(1);
  if (left?.length) back(projectId, "owner", err("Something on the list isn't done yet."));
  const { error } = await supabase.from("owner_walkthroughs").update({ ready_at: new Date().toISOString() }).eq("project_id", projectId);
  if (!error) await emailWalk(projectId, "your walk-through list is finished", "Everything on your walk-through list is fixed. Please look it over and sign off. If something isn't right yet, send it back from there.");
  walkDone(projectId, error, "walk_ready");
}

/** The owner signs off in person, on your phone. */
export async function signWalkthroughInPerson(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const from = await signedFrom();
  const { error } = await (await createClient()).rpc("sign_owner_walkthrough", { p_project: projectId, p_name: text(fd, "signer_name"), p_ip: from.ip, p_user_agent: from.userAgent });
  walkDone(projectId, error, "walk_signed");
}
