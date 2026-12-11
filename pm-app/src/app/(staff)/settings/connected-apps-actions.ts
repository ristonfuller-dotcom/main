"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { grantOwner, revokeGrant } from "@/lib/mcp/oauth";

/** Cut off one connected app. The owner can cut off anyone's; crew only their own. */
export async function disconnectApp(fd: FormData) {
  const me = await requireStaff();
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect("/settings?error=" + encodeURIComponent("That connection wasn't found."));
  const owner = await grantOwner(id);
  if (!owner || (me.role !== "owner" && owner !== me.id)) {
    redirect("/settings?error=" + encodeURIComponent("You can only disconnect your own apps."));
  }
  await revokeGrant(id);
  revalidatePath("/settings");
  redirect("/settings?saved=1#connected-apps");
}
