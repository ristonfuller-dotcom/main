import type { createClient } from "./supabase/server";
import { date, todayLocal } from "./format";

type DB = Awaited<ReturnType<typeof createClient>>;

export type PaperworkStatus = {
  missing: string[]; // what stops billing right now
  blocked: boolean; // missing items AND the rule is on
  warnings: string[]; // things running out in the next 30 days
};

/** What a sub still owes, whether that stops their invoices, and what's about to run out. */
export async function paperworkStatus(supabase: DB, subId: string): Promise<PaperworkStatus> {
  const [{ data: missingRows }, { data: noFile }, { data: rule }, { data: s }] = await Promise.all([
    supabase.rpc("sub_paperwork_missing", { p_sub_id: subId }),
    supabase.rpc("sub_certificates_missing", { p_sub_id: subId }),
    supabase.from("company_settings").select("require_paperwork").maybeSingle(),
    supabase.from("subs").select("insurance_expires, workers_comp_expires, workers_comp_exempt").eq("id", subId).maybeSingle(),
  ]);
  const missing = [...((missingRows as string[] | null) ?? []), ...((noFile as string[] | null) ?? [])].filter(Boolean);
  const today = todayLocal();
  const in30 = todayLocal(30);
  const warnings: string[] = [];
  const soon = (d: string | null | undefined, what: string) => {
    if (d && d >= today && d <= in30) warnings.push(`Your ${what} ends ${date(d)}.`);
  };
  soon(s?.insurance_expires as string | null, "liability insurance");
  if (!s?.workers_comp_exempt) soon(s?.workers_comp_expires as string | null, "workers comp");
  return { missing, blocked: missing.length > 0 && rule?.require_paperwork !== false, warnings };
}
