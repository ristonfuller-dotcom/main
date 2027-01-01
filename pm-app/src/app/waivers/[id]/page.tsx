import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile, homeFor } from "@/lib/auth";
import { PrintButton } from "@/components/PrintButton";
import { WAIVER_COLUMNS, signatureLines, signedWhen, type LienWaiver } from "@/lib/waivers";

export const metadata = { title: "Lien waiver" };

/** One signed lien waiver, as signed. Staff and the sub who signed it can open it, print it or save it as a PDF. */
export default async function WaiverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await getProfile();
  if (!me) redirect("/login");
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("lien_waivers").select(WAIVER_COLUMNS).eq("id", id).maybeSingle();
  if (!data) notFound();
  const w = data as unknown as LienWaiver;
  if (w.signed_how === "paper" && w.document_id) redirect(`/files/${w.document_id}`);
  const [title, ...paras] = w.body.split("\n\n");
  const [by, ...how] = signatureLines(w);
  return (
    <main className="page" style={{ maxWidth: "8.5in" }}>
      <div className="row no-print" style={{ gap: "0.5rem", margin: "1rem 0" }}>
        <a className="btn primary" href={`/waivers/${w.id}/pdf`}>Download PDF</a>
        <PrintButton />
        <Link className="btn" href={homeFor(me) === "/sub" ? "/sub" : "/bills"}>Back</Link>
      </div>
      <div className="print-sheet waiver-doc">
        {w.voided_at && (
          <div className="banner-bad">
            <div className="banner-title">Void: this waiver no longer counts</div>
            <div>{w.void_reason}, {signedWhen(w.voided_at)}.</div>
          </div>
        )}
        <h1 style={{ textAlign: "center", fontSize: "1.2rem" }}>{title}</h1>
        {paras.map((p, i) => (
          <p key={i} style={{ whiteSpace: "pre-wrap" }}>{p}</p>
        ))}
        <div style={{ marginTop: "2rem", borderTop: "1px solid #111", paddingTop: "0.5rem" }}>
          <strong>{by}</strong>
          {how.map((l) => <div className="small" key={l}>{l}</div>)}
        </div>
      </div>
    </main>
  );
}
