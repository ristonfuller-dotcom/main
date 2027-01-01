"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner, requireStaff } from "@/lib/auth";
import { bool, num, percentAsFraction, text } from "@/lib/form";
import { PROJECT_STATUSES, type ProjectStatus } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

function projectFields(fd: FormData) {
  const status = text(fd, "status") as ProjectStatus | null;
  const contractType = text(fd, "contract_type");
  return {
    name: text(fd, "name") ?? "Untitled project",
    client_id: text(fd, "client_id"),
    address: text(fd, "address"),
    property_owner: text(fd, "property_owner"),
    signing_company: text(fd, "signing_company"),
    signing_company_license: text(fd, "signing_company_license"),
    legal_description: text(fd, "legal_description"),
    status: status && PROJECT_STATUSES.includes(status) ? status : "lead",
    contract_type: contractType === "cost_plus" ? "cost_plus" : "fixed_price",
    tax_rate: percentAsFraction(fd, "tax_rate_pct"),
    start_date: text(fd, "start_date"),
    target_date: text(fd, "target_date"),
    notes: text(fd, "notes"),
    square_feet: num(fd, "square_feet") > 0 ? num(fd, "square_feet") : null,
    units: num(fd, "units") > 0 ? Math.round(num(fd, "units")) : null,
    project_type: text(fd, "project_type"),
    lender: text(fd, "lender"),
    use_for_pricing: bool(fd, "use_for_pricing"),
    pricing_basis: text(fd, "pricing_basis") === "budget" ? "budget" : "actual",
  };
}

/** Creates a client inline when the "new client" name box was filled in. */
async function resolveClient(fd: FormData, supabase: Awaited<ReturnType<typeof createClient>>) {
  const newName = text(fd, "new_client_name");
  if (!newName) return text(fd, "client_id");
  const { data, error } = await supabase
    .from("clients")
    .insert({ name: newName, email: text(fd, "new_client_email")?.toLowerCase() ?? null, phone: text(fd, "new_client_phone") })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function createProject(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  let id: string;
  let clientId: string | null = null;
  try {
    clientId = await resolveClient(fd, supabase);
    const { data, error } = await supabase
      .from("projects")
      .insert({ ...projectFields(fd), client_id: clientId })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    id = data.id;
  } catch (e) {
    redirect("/projects/new?error=" + encodeURIComponent((e as Error).message));
  }
  revalidatePath("/projects");
  // In-house jobs start with bid packages; client jobs land on the overview.
  redirect(clientId ? `/projects/${id}` : `/projects/${id}/scopes?ok=${encodeURIComponent("Job added. Next: pick the trades to bid out and upload the plans.")}`);
}

export async function updateProject(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update(projectFields(fd)).eq("id", id);
  if (error) redirect(`/projects/${id}?error=${encodeURIComponent(error.message)}`);
  revalidatePath(`/projects/${id}`);
  revalidatePath("/projects");
  redirect(`/projects/${id}?saved=1`);
}

/** Deleting a job wipes its bills, waivers and costs too, so only an owner can, and never one with a signed estimate. */
export async function deleteProject(fd: FormData) {
  await requireOwner();
  const id = text(fd, "id");
  if (!id || !bool(fd, "confirm")) {
    redirect(`/projects/${id}?error=${encodeURIComponent("Tick the box to confirm the delete.")}`);
  }
  const supabase = await createClient();
  const { data: job } = await supabase.from("projects").select("signed_estimate_id").eq("id", id).maybeSingle();
  if (job?.signed_estimate_id && !bool(fd, "confirm_signed")) {
    redirect(`/projects/${id}?error=${encodeURIComponent("This job has a signed estimate. Tick the second box too to delete it anyway.")}`);
  }
  const { error } = await supabase.from("projects").delete().eq("id", id);
  if (error) redirect(`/projects/${id}?error=${encodeURIComponent(error.message)}`);
  revalidatePath("/projects");
  redirect("/projects");
}

/** Start a new job from a past one: packages, schedule and a starting budget, in one step. */
export async function startJobLike(fd: FormData) {
  await requireStaff();
  const from = text(fd, "from");
  const back = (msg: string): never => redirect(`/projects/new/like?${String(fd.get("query") ?? "")}&error=${encodeURIComponent(msg)}`);
  if (!from) back("Pick the job to start from.");
  const name = text(fd, "name");
  if (!name) back("Give the new job a name.");
  const sf = num(fd, "square_feet");
  const units = num(fd, "units");
  const start = text(fd, "start");
  const schedule = bool(fd, "schedule");
  const packages = bool(fd, "packages");
  const supabase = await createClient();
  const { planStartLike, pickGroups } = await import("@/lib/start-like-load");
  // Worked out again here, from the database, rather than trusting the preview.
  const plan = await planStartLike(supabase, {
    from: from!,
    squareFeet: sf > 0 ? sf : null,
    start: start && /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : null,
    schedule,
    groups: bool(fd, "budget") ? pickGroups(fd.getAll("groups").map(String)) : [],
  });
  if (!plan) back("The job to copy from was not found.");
  const { data: id, error } = await supabase.rpc("start_job_like", {
    p_source: from,
    p_name: name,
    p_square_feet: sf > 0 ? sf : null,
    p_units: units > 0 ? Math.round(units) : null,
    p_packages: packages,
    p_invite_same_subs: packages && bool(fd, "invite"),
    p_bid_due: text(fd, "bid_due"),
    p_tasks: schedule ? plan!.tasks : [],
    p_budget: plan!.budget.lines.map((l) => ({ category: l.category, amount: l.amount })),
  });
  if (error || !id) back(error?.message ?? "Could not start the job.");
  revalidatePath("/projects");
  const made = [
    packages && plan!.packages.length ? `${plan!.packages.length} bid package${plan!.packages.length === 1 ? "" : "s"} (drafts, nothing sent)` : null,
    schedule && plan!.tasks.length ? `${plan!.tasks.length} schedule task${plan!.tasks.length === 1 ? "" : "s"}` : null,
    plan!.budget.lines.length ? `a starting budget of ${plan!.budget.lines.length} line${plan!.budget.lines.length === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  redirect(`/projects/${id}?ok=${encodeURIComponent(`Started from ${plan!.source.name}${made.length ? ": " + made.join(", ") : ""}. Check the packages before you send them.`)}`);
}
