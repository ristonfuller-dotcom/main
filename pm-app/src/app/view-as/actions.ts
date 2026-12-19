"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { previewAvailable } from "@/lib/preview";

const UUID = /^[0-9a-f-]{36}$/i;

/** Owner only: open the sub portal or owner portal as this sub or client, look-only. */
export async function startViewAs(formData: FormData) {
  const owner = await requireOwner();
  const kind = String(formData.get("kind") ?? "");
  const id = String(formData.get("id") ?? "");
  if (!previewAvailable() || (kind !== "sub" && kind !== "client") || !UUID.test(id)) redirect("/today");
  const { PREVIEW_COOKIE, PREVIEW_MAX_AGE, signPreview } = await import("@/lib/local/preview");
  (await cookies()).set(PREVIEW_COOKIE, signPreview(owner.id, kind, id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: PREVIEW_MAX_AGE,
    secure: process.env.PM_ONLINE === "1",
  });
  redirect(kind === "sub" ? "/sub" : "/portal");
}
