import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** A lien waiver the app filled in and the sub signed in the portal. */
export type LienWaiver = {
  id: string;
  sub_invoice_id: string;
  sub_id: string;
  project_id: string;
  kind: "conditional" | "unconditional";
  amount: number;
  through_date: string;
  body: string;
  signed_name: string;
  signed_title: string | null;
  signed_at: string;
};

/** Signed waivers for these invoices, by invoice. */
export async function waiversForInvoices(supabase: DB, invoiceIds: string[]): Promise<Map<string, LienWaiver[]>> {
  const out = new Map<string, LienWaiver[]>();
  if (!invoiceIds.length) return out;
  const { data } = await supabase.from("lien_waivers").select("*").in("sub_invoice_id", invoiceIds).order("signed_at");
  for (const w of (data ?? []) as LienWaiver[]) {
    out.set(w.sub_invoice_id, [...(out.get(w.sub_invoice_id) ?? []), w]);
  }
  return out;
}

export const WAIVER_KIND_LABEL: Record<LienWaiver["kind"], string> = {
  conditional: "Conditional waiver",
  unconditional: "Unconditional waiver",
};

/** The waiver as a small stand-alone web page (for the draw packet zip). Prints cleanly; "Save as PDF" makes a file. */
export function waiverHtml(w: LienWaiver): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const [title, ...rest] = w.body.split("\n\n");
  const signed = new Date(w.signed_at).toLocaleString("en-US", { timeZone: "America/Anchorage", dateStyle: "long", timeStyle: "short" });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:Georgia,serif;max-width:7in;margin:0.6in auto;line-height:1.45;color:#111}h1{font-size:15pt;text-align:center}p{white-space:pre-wrap}.sig{margin-top:2em;border-top:1px solid #111;padding-top:.5em}</style>
</head><body><h1>${esc(title)}</h1>${rest.map((p) => `<p>${esc(p)}</p>`).join("")}
<div class="sig"><strong>Signed electronically by ${esc(w.signed_name)}${w.signed_title ? `, ${esc(w.signed_title)}` : ""}</strong><br>on ${esc(signed)} (Alaska time), in the Job Manager sub portal.<br>Waiver ID ${esc(w.id)}</div>
</body></html>`;
}
