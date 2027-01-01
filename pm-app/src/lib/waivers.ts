import type { createClient } from "./supabase/server";
import { textPdf } from "./pdf";

type DB = Awaited<ReturnType<typeof createClient>>;

/** A lien waiver on record: signed in the portal, or on paper with its file. Never deleted, only marked void. */
export type LienWaiver = {
  id: string;
  sub_invoice_id: string;
  sub_id: string;
  project_id: string;
  kind: "conditional" | "unconditional";
  /** For the last payment on the contract. */
  final: boolean;
  /** The money paid: the bill less retainage. */
  amount: number;
  retainage_held: number;
  through_date: string;
  body: string;
  /** What the sub kept (open extra work and what they listed), in words. */
  kept: string | null;
  signed_name: string | null;
  signed_title: string | null;
  signed_at: string;
  signed_how: "portal" | "paper";
  document_id: string | null;
  voided_at: string | null;
  void_reason: string | null;
};

/** Everything but the signing computer's address, which nobody needs on a page. */
export const WAIVER_COLUMNS =
  "id, sub_invoice_id, sub_id, project_id, kind, final, amount, retainage_held, through_date, body, kept, signed_name, signed_title, signed_at, signed_how, document_id, voided_at, void_reason";

/** A supplier or sub of the sub who has to sign a waiver too. */
export type SupplierWaiver = {
  id: string;
  sub_invoice_id: string;
  sub_id: string;
  project_id: string;
  name: string;
  amount: number;
  added_by_office: boolean;
  document_id: string | null;
  received_at: string | null;
  not_needed_at: string | null;
};

/** Does this one still hold up payment? The same rule as sub_invoice_pay_blockers_on. */
export const supplierWaiverMissing = (s: SupplierWaiver, min: number) =>
  !s.document_id && !s.not_needed_at && (s.added_by_office || Number(s.amount) >= min);

export const waiverName = (w: Pick<LienWaiver, "kind" | "final">) =>
  `${w.kind === "conditional" ? "Conditional" : "Unconditional"} waiver${w.final ? ", final payment" : ""}`;

/** Where to open a waiver: the page we made, or the paper one's file. */
export const waiverHref = (w: Pick<LienWaiver, "id" | "signed_how" | "document_id">) =>
  w.signed_how === "paper" && w.document_id ? `/files/${w.document_id}` : `/waivers/${w.id}`;

export async function supplierWaivers(supabase: DB, invoiceIds: string[]): Promise<Map<string, SupplierWaiver[]>> {
  const out = new Map<string, SupplierWaiver[]>();
  if (!invoiceIds.length) return out;
  const { data } = await supabase.from("supplier_waivers").select("*").in("sub_invoice_id", invoiceIds).order("created_at");
  for (const s of (data ?? []) as SupplierWaiver[]) out.set(s.sub_invoice_id, [...(out.get(s.sub_invoice_id) ?? []), s]);
  return out;
}

export const signedWhen = (at: string) =>
  `${new Date(at).toLocaleString("en-US", { timeZone: "America/Anchorage", dateStyle: "long", timeStyle: "short" })} (Alaska time)`;

/** The signature lines under a waiver signed in the portal. */
export const signatureLines = (w: LienWaiver) => [
  `Signed electronically by ${w.signed_name}${w.signed_title ? `, ${w.signed_title}` : ""}`,
  `on ${signedWhen(w.signed_at)}, in the Job Manager sub portal.`,
  `Waiver ID ${w.id}`,
];

/** The signed waiver as a PDF. */
export function waiverPdf(w: LienWaiver): Buffer {
  const [title, ...rest] = w.body.split("\n\n");
  return textPdf({
    title: w.voided_at ? `VOID: ${title}` : title,
    blocks: [
      ...(w.voided_at ? [{ heading: `Void since ${signedWhen(w.voided_at)}`, text: w.void_reason ?? "" }] : []),
      ...rest.map((text) => ({ text })),
      { heading: signatureLines(w)[0], text: signatureLines(w).slice(1).join("\n") },
    ],
  });
}

/** What a job still needs before its waivers can be signed. The same rule as waiver_job_missing. */
export function waiverJobMissing(p: { property_owner?: string | null; address?: string | null; legal_description?: string | null }): string[] {
  return [
    p.property_owner?.trim() ? "" : "property owner",
    p.address?.trim() || p.legal_description?.trim() ? "" : "address or legal description",
  ].filter(Boolean);
}
