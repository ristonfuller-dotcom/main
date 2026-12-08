import "server-only";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

export type ContractView = {
  id: string;
  project_id: string;
  sub_id: string;
  title: string;
  amount: number;
  created_at: string;
  terms: string | null;
  scope_of_work: string | null;
  start_date: string | null;
  finish_date: string | null;
  special_terms: string | null;
  sent_at: string | null;
  budget_line_id: string | null;
  scope_id: string | null;
  sign_required: boolean;
  signed_at: string | null;
  signed_name: string | null;
  signed_how: "portal" | "paper" | null;
  job: { name: string; address: string | null } | null;
  sub: { name: string; contact_name: string | null; email: string | null; phone: string | null } | null;
  company: { name: string; phone: string | null; email: string | null; address: string | null } | null;
  scope: { description: string | null } | null;
  bid: { notes: string | null; exclusions: string | null } | null;
  checklist: { label: string; is_alternate: boolean; answer: "in" | "out" | "price" | null; amount: number | null }[];
  schedule: { name: string; start_date: string | null; end_date: string | null }[];
};

/** Everything that goes on a subcontract. Works for staff and for the sub (row-level security decides). */
export async function loadContract(supabase: DB, id: string): Promise<ContractView | null> {
  const { data: c } = await supabase.from("subcontracts").select("*").eq("id", id).maybeSingle();
  if (!c) return null;
  const scopeId = c.scope_id as string | null;
  const [{ data: proj }, { data: jobs }, { data: sub }, { data: company }, { data: scope }, { data: bid }, { data: items }, { data: tasks }] = await Promise.all([
    supabase.from("projects").select("name, address").eq("id", c.project_id as string).maybeSingle(),
    supabase.rpc("sub_projects"),
    supabase.from("subs").select("name, contact_name, email, phone").eq("id", c.sub_id as string).maybeSingle(),
    supabase.from("company_settings").select("name, phone, email, address").maybeSingle(),
    scopeId ? supabase.from("scopes").select("description").eq("id", scopeId).maybeSingle() : Promise.resolve({ data: null }),
    scopeId
      ? supabase.from("sub_bids").select("id, notes, exclusions").eq("scope_id", scopeId).eq("sub_id", c.sub_id as string).maybeSingle()
      : Promise.resolve({ data: null }),
    scopeId ? supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", scopeId).order("sort") : Promise.resolve({ data: [] }),
    supabase
      .from("schedule_tasks")
      .select("name, start_date, end_date")
      .eq("project_id", c.project_id as string)
      .eq("sub_id", c.sub_id as string)
      .order("start_date"),
  ]);
  const bidId = (bid as { id?: string } | null)?.id;
  const { data: answers } = bidId
    ? await supabase.from("bid_item_answers").select("item_id, answer, amount").eq("bid_id", bidId)
    : { data: [] as { item_id: string; answer: string; amount: number | null }[] };
  const ans = new Map((answers ?? []).map((a) => [a.item_id as string, a]));
  const job =
    (proj as { name: string; address: string | null } | null) ??
    ((jobs as { id: string; name: string; address: string | null }[] | null) ?? []).find((j) => j.id === c.project_id) ??
    null;
  return {
    id: c.id as string,
    project_id: c.project_id as string,
    sub_id: c.sub_id as string,
    title: c.title as string,
    amount: Number(c.amount),
    created_at: c.created_at as string,
    terms: (c.terms as string | null) ?? null,
    scope_of_work: (c.scope_of_work as string | null) ?? null,
    start_date: (c.start_date as string | null) ?? null,
    finish_date: (c.finish_date as string | null) ?? null,
    special_terms: (c.special_terms as string | null) ?? null,
    sent_at: (c.sent_at as string | null) ?? null,
    budget_line_id: (c.budget_line_id as string | null) ?? null,
    scope_id: scopeId,
    sign_required: c.sign_required !== false,
    signed_at: (c.signed_at as string | null) ?? null,
    signed_name: (c.signed_name as string | null) ?? null,
    signed_how: (c.signed_how as "portal" | "paper" | null) ?? null,
    job: job ? { name: job.name, address: job.address ?? null } : null,
    sub: (sub as ContractView["sub"]) ?? null,
    company: (company as ContractView["company"]) ?? null,
    scope: (scope as ContractView["scope"]) ?? null,
    bid: bid ? { notes: (bid as { notes: string | null }).notes, exclusions: (bid as { exclusions: string | null }).exclusions } : null,
    checklist: ((items ?? []) as { id: string; label: string; is_alternate: boolean }[]).map((i) => {
      const a = ans.get(i.id);
      return { label: i.label, is_alternate: i.is_alternate, answer: (a?.answer as "in" | "out" | "price" | undefined) ?? null, amount: a?.amount != null ? Number(a.amount) : null };
    }),
    schedule: ((tasks ?? []) as ContractView["schedule"]) ?? [],
  };
}
