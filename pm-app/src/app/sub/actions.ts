"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSub } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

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
  const contractId = text(fd, "subcontract_id")!;
  const path = `/sub/contracts/${contractId}`;
  const supabase = await createClient();
  const { error } = await supabase.rpc("submit_sub_invoice", {
    p_subcontract_id: contractId,
    p_invoice_no: text(fd, "invoice_no") ?? "",
    p_invoice_date: text(fd, "invoice_date"),
    p_amount: num(fd, "amount"),
    p_description: text(fd, "description") ?? "",
  });
  go(path, error ? `error=${encodeURIComponent(error.message)}` : "sent=1");
}
