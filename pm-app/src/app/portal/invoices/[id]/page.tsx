import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { InvoiceView } from "@/components/InvoiceView";
import { createClient } from "@/lib/supabase/server";
import type { ClientInvoice, InvoiceLine, Payment } from "@/lib/invoices";

export const metadata = { title: "Invoice" };

export default async function PortalInvoice({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  // Row-level security shows only this client's sent invoices.
  const { data: inv } = await supabase.from("client_invoices").select("*").eq("id", id).maybeSingle();
  if (!inv) notFound();
  const [{ data: lines }, { data: pays }, { data: company }, { data: project }] = await Promise.all([
    supabase.from("client_invoice_lines").select("*").eq("invoice_id", id).order("sort"),
    supabase.from("client_payments").select("*").eq("invoice_id", id),
    supabase.from("company_settings").select("*").single(),
    supabase.from("projects").select("name, address").eq("id", inv.project_id as string).maybeSingle(),
  ]);
  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href="/portal/invoices">← Invoices</Link>
        <span className="spacer" />
        <PrintButton />
      </div>
      <InvoiceView
        invoice={inv as ClientInvoice}
        lines={(lines ?? []) as InvoiceLine[]}
        payments={(pays ?? []) as Payment[]}
        company={company}
        project={{ name: (project?.name as string) ?? "", address: project?.address as string | null }}
      />
    </>
  );
}
