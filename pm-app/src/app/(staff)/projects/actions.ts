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
