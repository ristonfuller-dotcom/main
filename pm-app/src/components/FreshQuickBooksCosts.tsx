import { getProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { FreshenOnOpen } from "./FreshenOnOpen";

const AN_HOUR = 60 * 60 * 1000;

/** On a page that shows QuickBooks costs: an owner opening it reads new ones, at most once an hour. */
export async function FreshQuickBooksCosts() {
  if ((await getProfile())?.role !== "owner") return null;
  const { data } = await (await createClient()).rpc("qbo_status");
  const st = data as { costs_from?: string | null; costs_pulled_at?: string | null } | null;
  if (!st?.costs_from) return null;
  if (st.costs_pulled_at && Date.now() - new Date(st.costs_pulled_at).getTime() < AN_HOUR) return null;
  return <FreshenOnOpen />;
}
