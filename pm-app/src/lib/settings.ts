import "server-only";
import { cache } from "react";
import { createClient } from "./supabase/server";

/** Are the client screens (estimates, client invoices, change orders, selections, clients) turned on? Off by default. */
export const clientFeaturesOn = cache(async (): Promise<boolean> => {
  const supabase = await createClient();
  const { data } = await supabase.from("company_settings").select("client_features").maybeSingle();
  return !!data?.client_features;
});
