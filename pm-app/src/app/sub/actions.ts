"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSub } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { submitInvoiceFromForm } from "@/lib/sub-invoice";
import { attachToSub, pickedFile } from "@/lib/files";

const go = (path: string, q: string): never => {
  revalidatePath(path);
  redirect(`${path}?${q}`);
};

export async function sendBid(fd: FormData) {
  await requireSub();
  const scopeId = text(fd, "scope_id")!;
  const path = `/sub/scopes/${scopeId}`;
  const amount = num(fd, "amount", -1);
  if (amount < 0) go(path, `error=${encodeURIComponent("Enter your price.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("submit_bid", { p_scope_id: scopeId, p_amount: amount, p_notes: text(fd, "notes") ?? "" });
  go(path, error ? `error=${encodeURIComponent(error.message)}` : "sent=1");
}

export async function sendInvoice(fd: FormData) {
  await requireSub();
  const contractId = text(fd, "subcontract_id");
  const back = text(fd, "back") === "home" ? "/sub" : `/sub/contracts/${contractId}`;
  const supabase = await createClient();
  const error = await submitInvoiceFromForm(supabase, fd);
  go(back, error ? `error=${encodeURIComponent(error)}` : "sent=1");
}

/** Mark one of my to-do / punch items done (or not). */
export async function setMyTodoDone(fd: FormData) {
  await requireSub();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_set_todo_done", { p_id: text(fd, "id"), p_done: text(fd, "done") === "1" });
  revalidatePath("/sub");
  redirect(error ? `/sub?error=${encodeURIComponent(error.message)}` : "/sub");
}

/** A sub sends their insurance certificate or W-9. */
export async function sendPaperwork(fd: FormData) {
  const me = await requireSub();
  const supabase = await createClient();
  let msg: string | null = null;
  try {
    const { error } = await supabase.rpc("sub_update_paperwork", {
      p_insurance_expires: text(fd, "insurance_expires"),
      p_workers_comp_expires: text(fd, "workers_comp_expires"),
      p_workers_comp_exempt: fd.get("workers_comp_exempt") === "on",
    });
    if (error) throw new Error(error.message);
    const coi = pickedFile(fd, "insurance_file");
    if (coi) await attachToSub(supabase, coi, me.sub_id, "insurance");
    const w9 = pickedFile(fd, "w9_file");
    if (w9) await attachToSub(supabase, w9, me.sub_id, "w9");
  } catch (e) {
    msg = (e as Error).message;
  }
  revalidatePath("/sub");
  redirect(msg ? `/sub?error=${encodeURIComponent(msg)}` : "/sub?paperwork=1");
}
