import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { scopePdf, type ScopeSheet } from "@/lib/scope-pdf";
import { createClient } from "@/lib/supabase/server";

type Job = { id: string; name: string; address: string | null };

/** A package's scope of work as a PDF, for staff and the subs invited to it (row-level security decides). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const missing = new NextResponse("Not found", { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(id) || !(await getProfile())) return missing;
  const supabase = await createClient();
  const { data: s } = await supabase.from("scopes").select("id, project_id, title, description, bid_due").eq("id", id).maybeSingle();
  if (!s) return missing;
  const [{ data: items }, { data: docs }, { data: own }, { data: theirs }, { data: company }] = await Promise.all([
    supabase.from("scope_items").select("label, is_alternate").eq("scope_id", id).order("sort"),
    supabase.from("documents").select("file_name, scope_id").eq("project_id", s.project_id as string).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("projects").select("id, name, address").eq("id", s.project_id as string).maybeSingle(),
    supabase.rpc("sub_projects"),
    supabase.from("company_settings").select("name, phone, email").maybeSingle(),
  ]);
  const job = (own as Job | null) ?? ((theirs as Job[] | null) ?? []).find((j) => j.id === s.project_id) ?? null;
  const pdf = scopePdf({
    title: s.title as string,
    bidDue: (s.bid_due as string | null) ?? null,
    description: (s.description as string | null) ?? null,
    items: (items ?? []) as ScopeSheet["items"],
    job: job ? { name: job.name, address: job.address } : null,
    company: company as ScopeSheet["company"],
    plans: (docs ?? []).filter((d) => !d.scope_id || d.scope_id === id).map((d) => d.file_name as string),
  });
  const name = `Scope - ${s.title as string}${job ? ` - ${job.name}` : ""}`.replace(/[^\w .()-]+/g, "_").slice(0, 100);
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}.pdf"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache, no-store" },
  });
}
