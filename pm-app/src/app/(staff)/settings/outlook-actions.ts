"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { asAdmin } from "@/lib/local/db";
import { removeOutlook } from "@/lib/outlook";
import { checkMailbox } from "@/lib/outlook-check";

const back = (note: string): never => {
  revalidatePath("/settings");
  redirect(`/settings?outlook=${note}#outlook`);
};

/** Starts a check and comes straight back: a busy mailbox can take a few minutes. */
export async function checkOutlookNow() {
  const me = await requireOwner();
  void checkMailbox(me.id);
  back("checking");
}

export async function saveOutlookRules(fd: FormData) {
  const me = await requireOwner();
  await asAdmin((db) => db.query("update public.outlook_connections set skip_property = $2 where user_id = $1", [me.id, fd.get("skip_property") === "on"]));
  back("saved");
}

export async function disconnectOutlook() {
  const me = await requireOwner();
  await removeOutlook(me.id);
  back("disconnected");
}
