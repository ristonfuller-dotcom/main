"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { round2 } from "@/lib/estimate-math";
import { createClient } from "@/lib/supabase/server";
import { emailOwner } from "@/lib/notify";
import { requestOrigin } from "@/lib/origin";
import { money, todayLocal } from "@/lib/format";

const go = (projectId: string, invId?: string, error?: string): never => {
  const path = `/projects/${projectId}/invoices${invId ? `/${invId}` : ""}`;
  revalidatePath(path);
  redirect(`${path}${error ? `?error=${encodeURIComponent(error)}` : ""}`);
};
const ids = (fd: FormData) => ({ projectId: text(fd, "project_id")!, invId: text(fd, "id")! });

export async function createInvoice(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const due = todayLocal(15);
  const { data, error } = await supabase.from("client_invoices").insert({ project_id: projectId, due_date: due }).select("id").single();
  if (error || !data) go(projectId, undefined, error?.message ?? "Could not create the invoice.");
  go(projectId, (data as { id: string }).id);
}

export async function saveInvoiceHeader(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const { error } = await supabase
    .from("client_invoices")
    .update({ invoice_date: text(fd, "invoice_date"), due_date: text(fd, "due_date"), notes: text(fd, "notes") })
    .eq("id", invId);
  go(projectId, invId, error?.message);
}

export async function addInvoiceLine(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const kind = text(fd, "kind");
  let description = text(fd, "description");
  let amount = num(fd, "amount");
  if (kind === "percent") {
    const pctVal = num(fd, "percent");
    const { data: p } = await supabase.from("projects").select("contract_price").eq("id", projectId).maybeSingle();
    const contract = Number(p?.contract_price ?? 0);
    if (!contract) go(projectId, invId, "This job has no contract price yet.");
    amount = round2((contract * pctVal) / 100);
    description = description ?? `Progress billing: ${pctVal}% of contract`;
  }
  if (!description || !amount) go(projectId, invId, "Enter a description and an amount.");
  const { error } = await supabase.from("client_invoice_lines").insert({ invoice_id: invId, description, amount, sort: 100 });
  go(projectId, invId, error?.message);
}

export async function addChangeOrderLines(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const coIds = fd.getAll("co_ids").map(String);
  if (!coIds.length) go(projectId, invId, "Tick the change orders to bill.");
  const { data: cos } = await supabase.from("change_orders").select("id, number, title, price_change").in("id", coIds);
  const { error } = await supabase.from("client_invoice_lines").insert(
    (cos ?? []).map((c) => ({
      invoice_id: invId,
      description: `Change order #${c.number}: ${c.title}`,
      amount: Number(c.price_change),
      change_order_id: c.id,
      sort: 200 + Number(c.number),
    })),
  );
  go(projectId, invId, error?.message);
}

export async function deleteInvoiceLine(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const { error } = await supabase.from("client_invoice_lines").delete().eq("id", text(fd, "line_id")!);
  go(projectId, invId, error?.message);
}

export async function setInvoiceStatus(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const to = text(fd, "to");
  if (!to || !["draft", "sent", "void"].includes(to)) go(projectId, invId, "Unknown status.");
  const supabase = await createClient();
  const patch: Record<string, unknown> = { status: to };
  if (to === "sent") patch.sent_at = new Date().toISOString();
  const { data: before } = await supabase.from("client_invoices").select("status, number").eq("id", invId).maybeSingle();
  const { error } = await supabase.from("client_invoices").update(patch).eq("id", invId);
  if (!error && to === "sent" && before && before.status === "draft") {
    const { data: project } = await supabase.from("projects").select("name, client_id").eq("id", projectId).maybeSingle();
    const { data: lines } = await supabase.from("client_invoice_lines").select("amount").eq("invoice_id", invId);
    const total = (lines ?? []).reduce((s, l) => s + Number(l.amount), 0);
    if (project?.client_id) {
      await emailOwner(
        {
          kind: "owner_invoice",
          projectId,
          subject: `Invoice #${before.number} for ${project.name}`,
          body: `Invoice #${before.number} for ${project.name} is ready: ${money(total)}. You can see it, and how to pay, in your owner portal.`,
          linkPath: `/portal/invoices/${invId}`,
          dedupeKey: `owner_invoice:${invId}`,
        },
        await requestOrigin(),
      );
    }
  }
  go(projectId, invId, error?.message);
}

export async function deleteInvoice(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const { error } = await supabase.from("client_invoices").delete().eq("id", invId).eq("status", "draft");
  go(projectId, undefined, error?.message);
}

export async function recordPayment(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const amount = num(fd, "amount");
  if (!(amount > 0)) go(projectId, invId, "Enter the amount received.");
  const supabase = await createClient();
  const { error } = await supabase.from("client_payments").insert({
    invoice_id: invId,
    amount,
    paid_date: text(fd, "paid_date") ?? todayLocal(),
    method: text(fd, "method"),
    reference: text(fd, "reference"),
  });
  go(projectId, invId, error?.message);
}

export async function deletePayment(fd: FormData) {
  await requireStaff();
  const { projectId, invId } = ids(fd);
  const supabase = await createClient();
  const { error } = await supabase.from("client_payments").delete().eq("id", text(fd, "payment_id")!);
  go(projectId, invId, error?.message);
}
