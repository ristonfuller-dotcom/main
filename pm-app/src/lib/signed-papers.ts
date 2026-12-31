import "server-only";
import type { createClient } from "./supabase/server";
import { localDate } from "./format";
import { readStoredFile } from "./files";
import { WAIVER_COLUMNS, waiverHref, waiverName, waiverPdf, type LienWaiver, type SupplierWaiver } from "./waivers";

type DB = Awaited<ReturnType<typeof createClient>>;

/** One signed paper, whatever kind it is. */
export type SignedPaper = {
  id: string;
  projectId: string;
  /** Who signed: the sub's or client's name. */
  who: string;
  subId: string | null;
  title: string;
  /** YYYY-MM-DD, Alaska. */
  signedOn: string;
  signedBy: string | null;
  amount: number | null;
  /** Anything worth reading before relying on it, like what the sub kept. */
  note: string | null;
  /** Why it no longer counts. Null = good. */
  voidReason: string | null;
  href: string;
  /** The file for the download. */
  file: () => Promise<{ ext: string; data: Uint8Array }>;
};

export type SignedFilter = { job?: string; sub?: string };
/** To add a kind of paper to the page and the download, add a source here. */
export type SignedSource = { section: string; load: (supabase: DB, f: SignedFilter) => Promise<SignedPaper[]> };

type Names = Map<string, string>;
const subNames = async (supabase: DB): Promise<Names> => {
  const { data } = await supabase.from("subs").select("id, name");
  return new Map((data ?? []).map((s) => [s.id as string, s.name as string]));
};

/** An uploaded file, by its document id. */
export async function storedFile(supabase: DB, documentId: string) {
  const { data } = await supabase.from("documents").select("file_name, storage_path").eq("id", documentId).maybeSingle();
  if (!data) throw new Error("File not found");
  return { ext: /\.(\w{2,4})$/.exec(data.file_name as string)?.[1] ?? "pdf", data: await readStoredFile(supabase, data.storage_path as string) };
}

const waivers: SignedSource = {
  section: "Lien waivers",
  async load(supabase, f) {
    let q = supabase.from("lien_waivers").select(WAIVER_COLUMNS).order("signed_at", { ascending: false });
    if (f.job) q = q.eq("project_id", f.job);
    if (f.sub) q = q.eq("sub_id", f.sub);
    const [{ data, error }, names] = await Promise.all([q, subNames(supabase)]);
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as LienWaiver[]).map((w) => ({
      id: w.id,
      projectId: w.project_id,
      who: names.get(w.sub_id) ?? "A sub",
      subId: w.sub_id,
      title: waiverName(w),
      signedOn: localDate(w.signed_at),
      signedBy: w.signed_how === "paper" ? "On paper" : w.signed_name,
      amount: Number(w.amount),
      note: w.kept ? `Kept: ${w.kept}` : null,
      voidReason: w.voided_at ? (w.void_reason ?? "Void") : null,
      href: waiverHref(w),
      file: async () => (w.signed_how === "paper" && w.document_id ? storedFile(supabase, w.document_id) : { ext: "pdf", data: waiverPdf(w) }),
    }));
  },
};

const suppliers: SignedSource = {
  section: "Supplier waivers",
  async load(supabase, f) {
    let q = supabase.from("supplier_waivers").select("*").not("document_id", "is", null).order("received_at", { ascending: false });
    if (f.job) q = q.eq("project_id", f.job);
    if (f.sub) q = q.eq("sub_id", f.sub);
    const [{ data, error }, names] = await Promise.all([q, subNames(supabase)]);
    if (error) throw new Error(error.message);
    return ((data ?? []) as SupplierWaiver[]).map((s) => ({
      id: s.id,
      projectId: s.project_id,
      who: s.name,
      subId: s.sub_id,
      title: `Waiver from ${s.name}`,
      signedOn: localDate(s.received_at!),
      signedBy: "On paper",
      amount: Number(s.amount) || null,
      note: `Supplier to ${names.get(s.sub_id) ?? "a sub"}`,
      voidReason: null,
      href: `/files/${s.document_id}`,
      file: () => storedFile(supabase, s.document_id!),
    }));
  },
};

export const SIGNED_SOURCES: SignedSource[] = [waivers, suppliers];

export const loadSigned = (supabase: DB, f: SignedFilter) =>
  Promise.all(SIGNED_SOURCES.map(async (s) => ({ section: s.section, papers: await s.load(supabase, f) })));

const ID = /^[0-9a-f-]{36}$/i;
/** Job and sub from the page address, only if they look like ids. */
export const signedFilter = (q: { job?: string | null; sub?: string | null }): SignedFilter => ({
  job: q.job && ID.test(q.job) ? q.job : undefined,
  sub: q.sub && ID.test(q.sub) ? q.sub : undefined,
});
