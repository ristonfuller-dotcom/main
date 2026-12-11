"use server";

import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { checkAuthorize, createCode, returnAddress } from "@/lib/mcp/oauth";
import { connectorAvailable } from "@/lib/mcp/http";

function fields(form: FormData): Record<string, string | undefined> {
  const q: Record<string, string | undefined> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") q[k] = v;
  return q;
}

export async function allowAccess(form: FormData) {
  if (!connectorAvailable()) redirect("/today");
  const req = await checkAuthorize(fields(form));
  if ("error" in req) redirect("/today");
  const profile = await getProfile();
  if (!profile || (profile.role !== "owner" && profile.role !== "crew")) redirect("/login");
  const code = await createCode(req, profile.id);
  redirect(returnAddress(req.redirectUri, { code, state: req.state, iss: null }));
}

export async function denyAccess(form: FormData) {
  const req = await checkAuthorize(fields(form));
  if ("error" in req) redirect("/today");
  redirect(returnAddress(req.redirectUri, { error: "access_denied", state: req.state }));
}
