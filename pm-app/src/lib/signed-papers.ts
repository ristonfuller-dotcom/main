import "server-only";
import type { createClient } from "./supabase/server";
import { date, localDate, money } from "./format";
import { loadContract } from "./contract";
import { ownerContractPdf, subcontractPdf } from "./contract-pdf";
import { readStoredFile } from "./files";
import { loadOwnerContract } from "./owner-contract";
import type { OwnerContract } from "./owner-portal";
import { textPdf } from "./pdf";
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

/** The newest scan of a contract signed on paper, if someone attached one. */
async function contractScan(supabase: DB, column: "subcontract_id" | "owner_contract_id", id: string) {
  const { data } = await supabase.from("documents").select("id").eq(column, id).order("created_at", { ascending: false }).limit(1);
  return data?.[0] ? storedFile(supabase, data[0].id as string) : null;
}
const pdf = (data: Uint8Array) => ({ ext: "pdf", data });
const bySigner = (how: string | null, name: string | null) => (how === "paper" ? "On paper" : name);

const subcontracts: SignedSource = {
  section: "Subcontracts",
  async load(supabase, f) {
    let q = supabase.from("subcontracts").select("id, project_id, sub_id, title, amount, signed_at, signed_name, signed_how, signed_doc").not("signed_at", "is", null).order("signed_at", { ascending: false });
    if (f.job) q = q.eq("project_id", f.job);
    if (f.sub) q = q.eq("sub_id", f.sub);
    const [{ data, error }, names] = await Promise.all([q, subNames(supabase)]);
    if (error) throw new Error(error.message);
    return (data ?? []).map((c) => {
      const id = c.id as string;
      const saved = c.signed_doc as { amount?: number; saved_later?: string } | null;
      return {
        id,
        projectId: c.project_id as string,
        who: names.get(c.sub_id as string) ?? "A sub",
        subId: c.sub_id as string,
        title: `Subcontract: ${c.title}`,
        signedOn: localDate(c.signed_at as string),
        signedBy: bySigner(c.signed_how as string | null, c.signed_name as string | null),
        // The price that was signed. Change orders are listed on their own.
        amount: Number(saved?.amount ?? c.amount),
        note: saved?.saved_later ? "Signed before the app kept a copy at signing" : null,
        voidReason: null,
        href: `/projects/${c.project_id}/contracts/${id}`,
        file: async () => {
          const scan = c.signed_how === "paper" ? await contractScan(supabase, "subcontract_id", id) : null;
          if (scan) return scan;
          const view = await loadContract(supabase, id);
          if (!view) throw new Error("Contract not found");
          return pdf(subcontractPdf(view));
        },
      };
    });
  },
};

const ownerContracts: SignedSource = {
  section: "Owner contracts",
  async load(supabase, f) {
    if (f.sub) return [];
    let q = supabase.from("owner_contracts").select("*").not("signed_at", "is", null).order("signed_at", { ascending: false });
    if (f.job) q = q.eq("project_id", f.job);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return ((data ?? []) as (OwnerContract & { signed_doc: { amount?: number; owner?: { name: string } | null; saved_later?: string } | null })[]).map((c) => ({
      id: c.id,
      projectId: c.project_id,
      who: c.signed_doc?.owner?.name ?? "Client",
      subId: null,
      title: "Owner contract",
      signedOn: localDate(c.signed_at!),
      signedBy: bySigner(c.signed_how, c.signed_name),
      amount: Number(c.signed_doc?.amount ?? c.amount) || null,
      note: c.signed_doc?.saved_later ? "Signed before the app kept a copy at signing" : null,
      voidReason: null,
      href: `/projects/${c.project_id}/owner/contract`,
      file: async () => {
        const scan = c.signed_how === "paper" ? await contractScan(supabase, "owner_contract_id", c.id) : null;
        if (scan) return scan;
        const view = await loadOwnerContract(supabase, c);
        if (!view) throw new Error("Contract not found");
        return pdf(ownerContractPdf(view));
      },
    }));
  },
};

/** Change orders the job's owner approved in the portal, or that a sub agreed to. */
const changeOrders: SignedSource = {
  section: "Change orders",
  async load(supabase, f) {
    let q = supabase
      .from("change_orders")
      .select("id, project_id, number, title, description, price_change, days_change, sub_change, subcontract_id, approved_at, approved_by_name, approved_in_house, sub_agreed_at, sub_agreed_name, sub_agreed_how")
      .eq("status", "approved")
      .order("approved_at", { ascending: false });
    if (f.job) q = q.eq("project_id", f.job);
    const [{ data, error }, { data: contracts }, { data: projects }, names] = await Promise.all([
      q,
      supabase.from("subcontracts").select("id, sub_id"),
      supabase.from("projects").select("id, name, clients(name)"),
      subNames(supabase),
    ]);
    if (error) throw new Error(error.message);
    const subOf = new Map((contracts ?? []).map((c) => [c.id as string, c.sub_id as string]));
    const jobs = new Map((projects ?? []).map((p) => [p.id as string, { name: p.name as string, client: (p.clients as unknown as { name: string } | null)?.name }]));
    return (data ?? [])
      .filter((c) => c.sub_agreed_at || !c.approved_in_house)
      .map((c) => {
        const bySub = !!c.sub_agreed_at;
        const subId = bySub ? (subOf.get(c.subcontract_id as string) ?? null) : null;
        const job = jobs.get(c.project_id as string);
        const who = bySub ? (names.get(subId ?? "") ?? "A sub") : (job?.client ?? "Client");
        const amount = Number(bySub ? c.sub_change : c.price_change);
        const at = (bySub ? c.sub_agreed_at : c.approved_at) as string;
        const signer = (bySub ? c.sub_agreed_name : c.approved_by_name) as string;
        const outside = bySub && c.sub_agreed_how === "outside";
        return {
          id: c.id as string,
          projectId: c.project_id as string,
          who,
          subId,
          title: `Change order #${c.number}: ${c.title}`,
          signedOn: localDate(at),
          signedBy: signer,
          amount,
          note: outside ? "Agreed outside the app, recorded by the office" : null,
          voidReason: null,
          href: `/projects/${c.project_id}/change-orders/${c.id}`,
          file: async () =>
            pdf(
              textPdf({
                title: `Change order #${c.number}: ${c.title}`,
                blocks: [
                  { heading: "Job", text: job?.name ?? "" },
                  ...(c.description ? [{ heading: "What changes", text: c.description as string }] : []),
                  { heading: bySub ? "Change to the subcontract price" : "Change to the contract price", text: money(amount) },
                  ...(!bySub && Number(c.days_change) ? [{ heading: "Change to the schedule", text: `${c.days_change} days` }] : []),
                  { heading: `Agreed for ${who}`, text: `${signer}\n${outside ? "Agreed outside the app, recorded" : "Signed electronically"} ${date(at)} (Alaska time)` },
                  { text: `Change order ID ${c.id}` },
                ],
              }),
            ),
        };
      })
      .filter((p) => !f.sub || p.subId === f.sub);
  },
};

export const SIGNED_SOURCES: SignedSource[] = [subcontracts, ownerContracts, changeOrders, waivers, suppliers];

export const loadSigned = (supabase: DB, f: SignedFilter) =>
  Promise.all(SIGNED_SOURCES.map(async (s) => ({ section: s.section, papers: await s.load(supabase, f) })));

const ID = /^[0-9a-f-]{36}$/i;
/** Job and sub from the page address, only if they look like ids. */
export const signedFilter = (q: { job?: string | null; sub?: string | null }): SignedFilter => ({
  job: q.job && ID.test(q.job) ? q.job : undefined,
  sub: q.sub && ID.test(q.sub) ? q.sub : undefined,
});
