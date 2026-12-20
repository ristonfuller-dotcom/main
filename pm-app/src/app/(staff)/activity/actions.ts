"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/** Turn the "email me when a sub signs in" alert on or off. */
export async function setSubVisitEmail(fd: FormData) {
  await requireOwner();
  const on = fd.get("on") === "1";
  const supabase = await createClient();
  const { error } = await supabase.from("company_settings").update({ email_on_sub_visit: on }).eq("id", true);
  revalidatePath("/activity");
  redirect(`/activity?${error ? `error=${encodeURIComponent(error.message)}` : `saved=${on ? "on" : "off"}`}`);
}
