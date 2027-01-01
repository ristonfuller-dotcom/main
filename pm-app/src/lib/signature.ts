import "server-only";
import { headers } from "next/headers";
import { text } from "./form";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** Where a signature came from. Kept with it as proof; never shown to the other side. */
export async function signedFrom(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  return {
    ip: h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
    userAgent: h.get("user-agent"),
  };
}

/** Our side's signature from the send form, ready to save. Null when the name or title is missing. */
export async function ourSignature(fd: FormData) {
  const name = text(fd, "company_signed_name");
  const title = text(fd, "company_signed_title");
  if (!name || !title) return null;
  const from = await signedFrom();
  return {
    company_signed_name: name,
    company_signed_title: title,
    company_signed_at: new Date().toISOString(),
    company_signed_ip: from.ip?.slice(0, 100) ?? null,
    company_signed_user_agent: from.userAgent?.slice(0, 400) ?? null,
  };
}
export const NEEDS_OUR_SIGNATURE = "Type your name and title to sign for the company, then send it.";

export type Signer = { name: string; title: string };

/** Fill in the signer: this person's name, and the title they used last time. */
export async function lastSigner(supabase: DB, fullName: string | null): Promise<Signer> {
  const name = fullName?.trim() ?? "";
  if (!name) return { name: "", title: "" };
  const last = (table: "subcontracts" | "owner_contracts") =>
    supabase.from(table).select("company_signed_title").eq("company_signed_name", name).order("company_signed_at", { ascending: false }).limit(1).maybeSingle();
  const [a, b] = await Promise.all([last("subcontracts"), last("owner_contracts")]);
  return { name, title: ((a.data?.company_signed_title ?? b.data?.company_signed_title) as string | null | undefined) ?? "" };
}
