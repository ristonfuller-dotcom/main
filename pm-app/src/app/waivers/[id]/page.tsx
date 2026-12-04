import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile, homeFor } from "@/lib/auth";
import { PrintButton } from "@/components/PrintButton";
import type { LienWaiver } from "@/lib/waivers";

export const metadata = { title: "Lien waiver" };

/** One signed lien waiver, as signed. Staff and the sub who signed it can open it, print it or save it as a PDF. */
export default async function WaiverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await getProfile();
  if (!me) redirect("/login");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("lien_waivers").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const w = data as LienWaiver;
  const [title, ...paras] = w.body.split("\n\n");
  const signed = new Date(w.signed_at).toLocaleString("en-US", { timeZone: "America/Anchorage", dateStyle: "long", timeStyle: "short" });
  return (
    <main className="page" style={{ maxWidth: "8.5in" }}>
      <div className="row no-print" style={{ gap: "0.5rem", margin: "1rem 0" }}>
        <PrintButton />
        <Link className="btn" href={homeFor(me) === "/sub" ? "/sub" : "/bills"}>Back</Link>
        <span className="small muted">In the print window, pick &quot;Save as PDF&quot; to make a file.</span>
      </div>
      <div className="print-sheet waiver-doc">
        <h1 style={{ textAlign: "center", fontSize: "1.2rem" }}>{title}</h1>
        {paras.map((p, i) => (
          <p key={i} style={{ whiteSpace: "pre-wrap" }}>{p}</p>
        ))}
        <div style={{ marginTop: "2rem", borderTop: "1px solid #111", paddingTop: "0.5rem" }}>
          <strong>Signed electronically by {w.signed_name}{w.signed_title ? `, ${w.signed_title}` : ""}</strong>
          <div className="small">on {signed} (Alaska time), in the Job Manager sub portal.</div>
          <div className="small muted">Waiver ID {w.id}</div>
        </div>
      </div>
    </main>
  );
}
