import "server-only";
import { signaturesOf, type ContractCompany, type ContractJob, type Signatures } from "./contract";
import type { OwnerContract, OwnerContractKind } from "./owner-portal";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** What the owner contract says. Once signed, this is the copy saved at the signature and never changes. */
export type OwnerContractContent = {
  kind: OwnerContractKind;
  amount: number;
  fee_percent: number | null;
  scope_of_work: string | null;
  exclusions: string | null;
  payment_terms: string | null;
  start_date: string | null;
  finish_date: string | null;
  special_terms: string | null;
  terms: string | null;
  job: ContractJob | null;
  owner: { name: string; email: string | null; phone: string | null; address: string | null } | null;
  company: ContractCompany | null;
  allowances: { item: string; amount: number }[];
  plans: { name: string; added: string }[];
  saved_later?: string;
};

export type OwnerContractView = Signatures & { id: string; project_id: string; doc: OwnerContractContent; seen: string };

/** The owner contract page, for staff and for that job's owner (the database decides who may read it). */
export async function loadOwnerContract(supabase: DB, row: OwnerContract): Promise<OwnerContractView | null> {
  const { data } = await supabase.rpc("owner_contract_doc", { p_id: row.id });
  const p = data as { doc: OwnerContractContent; seen: string } | null;
  return p ? { ...signaturesOf(row), id: row.id, project_id: row.project_id, doc: p.doc, seen: p.seen } : null;
}
