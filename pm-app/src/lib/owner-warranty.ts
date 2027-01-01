import { cache } from "react";
import { createClient } from "./supabase/server";

export type OwnerReport = { id: string; sale_id: string; title: string; location: string | null; reported_on: string | null; done: boolean };
export type OwnerWarranty = { id: string; job: string; address: string | null; unit: string | null; closed_on: string; ends_on: string; reports: OwnerReport[] };

/** The signed-in buyer's own warranties, and what they reported on each. */
export const loadOwnerWarranties = cache(async (): Promise<OwnerWarranty[]> => {
  const supabase = await createClient();
  const [{ data: sales }, { data: reports }] = await Promise.all([supabase.rpc("owner_warranties"), supabase.rpc("owner_warranty_reports")]);
  return ((sales ?? []) as Omit<OwnerWarranty, "reports">[]).map((s) => ({ ...s, reports: ((reports ?? []) as OwnerReport[]).filter((r) => r.sale_id === s.id) }));
});
