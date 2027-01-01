import "server-only";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

type Plan = { name: string; added: string };
export type ContractJob = { name: string; address: string | null; property_owner: string | null; legal_description: string | null };
export type ContractCompany = { name: string; phone: string | null; email: string | null; address: string | null; license_no: string | null };

/** What the contract page says. Once signed, this is the copy saved at the signature and never changes. */
export type ContractContent = {
  title: string;
  /** The price before change orders, and what the change orders added up to at the time. */
  amount: number;
  changes: number;
  created_at: string;
  terms: string | null;
  scope_of_work: string | null;
  start_date: string | null;
  finish_date: string | null;
  special_terms: string | null;
  retainage_pct: number;
  job: ContractJob | null;
  sub: { name: string; contact_name: string | null; email: string | null; phone: string | null; address: string | null; license_no: string | null } | null;
  company: ContractCompany | null;
  scope: { description: string | null } | null;
  bid: { notes: string | null; exclusions: string | null } | null;
  checklist: { label: string; is_alternate: boolean; answer: "in" | "out" | "price" | null; amount: number | null }[];
  plans: Plan[];
  schedule: { name: string; start_date: string | null; end_date: string | null }[];
  /** Set when the contract was signed before the app saved copies. */
  saved_later?: string;
};

/** Who signed, on both kinds of contract. */
export type Signatures = {
  sent_at: string | null;
  signed_at: string | null;
  signed_name: string | null;
  signed_title: string | null;
  signed_how: "portal" | "paper" | null;
  company_signed_at: string | null;
  company_signed_name: string | null;
  company_signed_title: string | null;
};

export type ContractView = Signatures & {
  id: string;
  project_id: string;
  sub_id: string;
  /** The price now, change orders included. */
  amount: number;
  budget_line_id: string | null;
  scope_id: string | null;
  sign_required: boolean;
  doc: ContractContent;
  /** Goes back with the signature, so nobody signs a version they didn't read. */
  seen: string;
};

/** Everything that goes on a subcontract. Works for staff and for the sub (the database decides who may read it). */
export async function loadContract(supabase: DB, id: string): Promise<ContractView | null> {
  const [{ data: c }, { data: page }] = await Promise.all([
    supabase.from("subcontracts").select("*").eq("id", id).maybeSingle(),
    supabase.rpc("subcontract_doc", { p_id: id }),
  ]);
  const p = page as { doc: ContractContent; seen: string } | null;
  if (!c || !p) return null;
  return {
    ...signaturesOf(c),
    id: c.id as string,
    project_id: c.project_id as string,
    sub_id: c.sub_id as string,
    amount: Number(c.amount),
    budget_line_id: (c.budget_line_id as string | null) ?? null,
    scope_id: (c.scope_id as string | null) ?? null,
    sign_required: c.sign_required !== false,
    doc: p.doc,
    seen: p.seen,
  };
}

export function signaturesOf(c: Record<string, unknown>): Signatures {
  const s = (k: string) => (c[k] as string | null | undefined) ?? null;
  return {
    sent_at: s("sent_at"),
    signed_at: s("signed_at"),
    signed_name: s("signed_name"),
    signed_title: s("signed_title"),
    signed_how: s("signed_how") as Signatures["signed_how"],
    company_signed_at: s("company_signed_at"),
    company_signed_name: s("company_signed_name"),
    company_signed_title: s("company_signed_title"),
  };
}

/** The company name for a contract, or a stand-in while Settings is still blank. */
export const companyName = (c: { name: string | null } | null | undefined) => (c?.name && c.name !== "Your Company" ? c.name : "The Contractor");

/** The checklist from the sub's bid, sorted into what the price covers and what it doesn't. */
export function bidLists(d: ContractContent, money: (n: number) => string) {
  return {
    included: d.checklist.filter((i) => !i.is_alternate && i.answer === "in").map((i) => i.label),
    notIncluded: [
      ...d.checklist
        .filter((i) => !i.is_alternate && (i.answer === "out" || i.answer === "price"))
        .map((i) => (i.answer === "price" ? `${i.label} (offered separately at ${money(i.amount ?? 0)})` : i.label)),
      ...(d.bid?.exclusions ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    ],
    alternates: d.checklist.filter((i) => i.is_alternate && i.answer === "price").map((i) => `${i.label} ${money(i.amount ?? 0)}`),
  };
}
