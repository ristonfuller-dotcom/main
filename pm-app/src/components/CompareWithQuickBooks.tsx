import { createClient } from "@/lib/supabase/server";
import { CompareOnOpen } from "./CompareOnOpen";

const MINUTE = 60 * 1000;

/** For an owner opening Bills or Today: compares our bills with QuickBooks, at most once an hour (every 5 minutes while something is off). */
export async function CompareWithQuickBooks() {
  const supabase = await createClient();
  const [{ data }, { count }] = await Promise.all([
    supabase.from("qbo_connection").select("bills_checked_at").maybeSingle(),
    supabase.from("qbo_mismatches").select("key", { count: "exact", head: true }).eq("hidden", false),
  ]);
  if (!data) return null;
  const last = data.bills_checked_at ? new Date(data.bills_checked_at as string).getTime() : 0;
  if (Date.now() - last < (count ? 5 : 60) * MINUTE) return null;
  return <CompareOnOpen />;
}
