import "server-only";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** For each invoice: what still stands between it and being paid (empty = ready). */
export async function payBlockers(supabase: DB, invoiceIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  await Promise.all(
    invoiceIds.map(async (id) => {
      const { data } = await supabase.rpc("sub_invoice_pay_blockers", { p_invoice_id: id });
      out.set(id, ((data as string[] | null) ?? []).filter((b) => b !== "Approve it first"));
    }),
  );
  return out;
}

/** The pay checklist shown on each bill, in a fixed order. */
export const PAY_STEPS: { label: string; match: RegExp; onlyIfMissing?: boolean }[] = [
  { label: "Contract signed", match: /^Subcontract not signed/ },
  { label: "Paperwork current", match: /^Paperwork/ },
  { label: "Waiver for this invoice", match: /^Lien waiver for this invoice/ },
  { label: "Unconditional waiver for last payment", match: /^Unconditional waiver/ },
  { label: "Waivers from their suppliers", match: /^Waiver from supplier/, onlyIfMissing: true },
];
