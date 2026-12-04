import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { createClient } from "@/lib/supabase/server";
import { WAIVER_TEXT, drawBackup, drawSheet, subPaperwork, type Draw } from "@/lib/draw-packet";
import { date, money } from "@/lib/format";

export const metadata = { title: "Draw packet" };

export default async function DrawPacketPage({ params }: { params: Promise<{ id: string; drawId: string }> }) {
  const { id, drawId } = await params;
  const supabase = await createClient();
  const [{ data: draw }, { data: project }, { data: company }] = await Promise.all([
    supabase.from("draws").select("*").eq("id", drawId).maybeSingle(),
    supabase.from("projects").select("id, name, address").eq("id", id).maybeSingle(),
    supabase.from("company_settings").select("name, address, phone, email, license_no").single(),
  ]);
  if (!draw || !project || draw.project_id !== id) notFound();

  const sheet = await drawSheet(supabase, id, draw as Draw);
  const backup = await drawBackup(supabase, id, sheet.from, sheet.to);
  const subs = await subPaperwork(supabase, backup.items.map((i) => i.sub_id).filter((s): s is string => !!s));
  const noFile = backup.items.filter((i) => !i.docs.some((d) => d.doc_kind !== "waiver"));
  const noWaiver = backup.items.filter((i) => i.sub_invoice_id && (i.waiver_status ?? "none") === "none");
  const noInsurance = subs.filter((s) => !s.insurance || !s.insurance_expires || s.insurance_expires < sheet.to);
  const t = sheet.total;

  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name}</Link> /{" "}
        <Link href={`/projects/${id}/draws`}>Draws</Link> / <Link href={`/projects/${id}/draws/${drawId}`}>Draw #{draw.number}</Link>
      </div>

      <section className="card no-print stack">
        <h2 style={{ margin: 0 }}>Draw packet</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Everything the bank or client needs for this draw: the request, the line-by-line sheet, and the backup for each cost
          {sheet.from ? ` after ${date(sheet.from)}` : ""} through {date(sheet.to)}. Download the zip to email it (all the PDFs plus two
          spreadsheets), or print this page to PDF for the cover and summary.
        </p>
        <div className="row">
          <a className="btn primary" href={`/exports/draw-packet/${drawId}`}>Download packet (zip)</a>
          <PrintButton />
        </div>
        {noFile.length || noWaiver.length || noInsurance.length ? (
          <div className="notice small">
            <strong>Before you send it:</strong>
            <ul style={{ margin: "4px 0 0 1.1rem", padding: 0 }}>
              {noFile.length ? <li>{noFile.length} cost{noFile.length === 1 ? " has" : "s have"} no invoice file (marked below). Bills you paid through QuickBooks keep their PDFs there.</li> : null}
              {noWaiver.length ? <li>{noWaiver.length} sub invoice{noWaiver.length === 1 ? " has" : "s have"} no lien waiver.</li> : null}
              {noInsurance.map((s) => (
                <li key={s.id}>
                  {s.name}: insurance {s.insurance_expires ? `ends ${date(s.insurance_expires)}` : "date not on file"}
                  {s.insurance ? "" : ", no certificate uploaded"}.
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="success small" style={{ margin: 0 }}>Every cost has its paperwork.</p>
        )}
      </section>

      <section className="card">
        <div className="small muted">{[company?.name, company?.address, company?.phone, company?.email, company?.license_no ? `Lic. ${company.license_no}` : null].filter(Boolean).join(" · ")}</div>
        <h1 style={{ marginBottom: 4 }}>Draw request #{draw.number}</h1>
        <div>{project.name}{project.address ? ` · ${project.address}` : ""}</div>
        <div className="small muted">
          Date {date(draw.draw_date)} · Costs {sheet.from ? `after ${date(sheet.from)} ` : ""}through {date(sheet.to)}
          {draw.payer ? ` · To ${draw.payer}` : ""}
        </div>
        <table className="totals" style={{ maxWidth: 380, marginTop: "1rem" }}>
          <tbody>
            <tr><td>Total budget</td><td className="num">{money(t("budget"))}</td></tr>
            <tr><td>Drawn before</td><td className="num">{money(t("previous"))}</td></tr>
            <tr><td>This draw</td><td className="num">{money(t("current"))}</td></tr>
            {sheet.retainage ? <tr><td>Retainage ({Number(draw.retainage_pct)}%)</td><td className="num">−{money(sheet.retainage)}</td></tr> : null}
            <tr className="grand"><td>Amount requested</td><td className="num">{money(sheet.requested)}</td></tr>
            <tr><td>Balance left on the budget</td><td className="num">{money(t("balance"))}</td></tr>
          </tbody>
        </table>
        {draw.notes ? <p className="small" style={{ whiteSpace: "pre-wrap" }}>{draw.notes}</p> : null}
      </section>

      <h2>Line by line</h2>
      <section className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Budget line</th>
              <th className="num">Budget</th>
              <th className="num">Previous</th>
              <th className="num">This draw</th>
              <th className="num">To date</th>
              <th className="num">%</th>
              <th className="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((r) => (
              <tr key={r.id}>
                <td>{r.label}</td>
                <td className="num">{money(r.budget)}</td>
                <td className="num">{money(r.previous)}</td>
                <td className="num">{money(r.current)}</td>
                <td className="num">{money(r.toDate)}</td>
                <td className="num">{r.budget > 0 ? `${Math.round((r.toDate / r.budget) * 100)}%` : "—"}</td>
                <td className="num">{money(r.balance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{money(t("budget"))}</td>
              <td className="num">{money(t("previous"))}</td>
              <td className="num">{money(t("current"))}</td>
              <td className="num">{money(t("toDate"))}</td>
              <td className="num">{t("budget") > 0 ? `${Math.round((t("toDate") / t("budget")) * 100)}%` : "—"}</td>
              <td className="num">{money(t("balance"))}</td>
            </tr>
          </tfoot>
        </table>
      </section>

      <h2>Backup: costs in this period</h2>
      <section className="card table-wrap">
        {backup.items.length === 0 ? (
          <p className="muted">No costs are dated in this period. Check the draw&apos;s &quot;Costs through&quot; date.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Vendor</th>
                <th>Invoice #</th>
                <th>Category</th>
                <th className="num">Amount</th>
                <th>Files</th>
                <th>Lien waiver</th>
              </tr>
            </thead>
            <tbody>
              {backup.items.map((i) => {
                const files = i.docs.filter((d) => d.doc_kind !== "waiver");
                const waivers = i.docs.filter((d) => d.doc_kind === "waiver");
                return (
                  <tr key={i.id}>
                    <td className="nowrap">{date(i.entry_date)}</td>
                    <td>{i.vendor ?? "—"}<div className="small muted">{i.description}</div></td>
                    <td>{i.invoice_no ?? ""}</td>
                    <td>{i.category ?? ""}</td>
                    <td className="num">{money(i.amount)}</td>
                    <td className="small">
                      {files.length
                        ? files.map((d) => <div key={d.id}><a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">{d.file_name}</a></div>)
                        : <span className="muted">No file</span>}
                    </td>
                    <td className="small">
                      {i.sub_invoice_id ? WAIVER_TEXT[i.waiver_status ?? "none"] : <span className="muted">—</span>}
                      {waivers.map((d) => <div key={d.id}><a href={d.href ?? `/files/${d.id}`} target="_blank" rel="noopener noreferrer">{d.file_name}</a></div>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr><td colSpan={4}>Total costs in period</td><td className="num">{money(backup.total)}</td><td colSpan={2} /></tr>
            </tfoot>
          </table>
        )}
      </section>

      {subs.length ? (
        <>
          <h2>Sub insurance</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Sub</th><th>Insurance good until</th><th>Certificate</th></tr></thead>
              <tbody>
                {subs.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td>{s.insurance_expires ? date(s.insurance_expires) : "Not on file"}</td>
                    <td className="small">{s.insurance ? <a href={`/files/${s.insurance.id}`} target="_blank" rel="noopener noreferrer">{s.insurance.file_name}</a> : <span className="muted">None uploaded</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </>
  );
}
