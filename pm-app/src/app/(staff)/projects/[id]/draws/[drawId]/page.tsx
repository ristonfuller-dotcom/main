import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { createClient } from "@/lib/supabase/server";
import { drawSheet, type Draw } from "@/lib/draw-packet";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { deleteDraw, saveDraw, setDrawStatus } from "../../../draw-actions";

export const metadata = { title: "Draw" };

const STATUS: Record<string, string> = { draft: "Draft", submitted: "Submitted", funded: "Funded", void: "Void" };
const BADGE: Record<string, string> = { draft: "draft", submitted: "sent", funded: "signed", void: "lost" };

export default async function DrawPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; drawId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id, drawId } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: draw }, { data: project }, { data: company }] = await Promise.all([
    supabase.from("draws").select("*").eq("id", drawId).maybeSingle(),
    supabase.from("projects").select("id, name, address").eq("id", id).maybeSingle(),
    supabase.from("company_settings").select("name").single(),
  ]);
  if (!draw || !project || draw.project_id !== id) notFound();

  const { rows, total: t, retainage } = await drawSheet(supabase, id, draw as Draw);
  const editable = draw.status === "draft";
  const hidden = (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="id" value={drawId} />
    </>
  );

  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name}</Link> /{" "}
        <Link href={`/projects/${id}/draws`}>Draws</Link>
      </div>
      <div className="page-head">
        <div>
          <div className="small muted">{company?.name}</div>
          <h1>
            Draw #{draw.number} · {project.name}
          </h1>
          <div className="row small muted">
            <span className={`badge ${BADGE[draw.status]}`}>{STATUS[draw.status]}</span>
            <span>Date {date(draw.draw_date)}</span>
            {draw.period_end ? <span>Costs through {date(draw.period_end)}</span> : null}
            {draw.payer ? <span>To {draw.payer}</span> : null}
            {draw.funded_amount !== null ? <span>Funded {money(draw.funded_amount)} on {date(draw.funded_date)}</span> : null}
          </div>
        </div>
        <div className="row no-print">
          <Link className="btn" href={`/projects/${id}/draws/${drawId}/packet`}>Draw packet</Link>
          <PrintButton />
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {!editable && draw.status !== "void" ? (
        <p className="notice small no-print">Amounts are locked once a draw is submitted. Move it back to draft to change them.</p>
      ) : null}

      {draw.status === "draft" && (() => {
        // Lenders send back a draw that asks past a line's budget or ahead of what was spent.
        const over = rows.filter((r) => r.current > 0 && r.budget > 0 && r.toDate > r.budget + 0.005);
        const ahead = rows.filter((r) => r.current > 0 && r.toDate > r.actual + 0.005 && !over.includes(r));
        if (!over.length && !ahead.length) return null;
        return (
          <div className="notice no-print" style={{ marginBottom: "1rem" }}>
            <strong>Check before you send:</strong>
            <ul style={{ margin: "0.25rem 0 0", paddingLeft: "1.2rem" }}>
              {over.map((r) => (
                <li key={r.id}>{r.label}: drawn to date {money(r.toDate)} is more than its budget {money(r.budget)}.</li>
              ))}
              {ahead.map((r) => (
                <li key={r.id}>{r.label}: drawn to date {money(r.toDate)} is more than spent so far {money(r.actual)}.</li>
              ))}
            </ul>
          </div>
        );
      })()}
      <form action={saveDraw}>
        {hidden}
        <section className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Budget line</th>
                <th className="num">Budget</th>
                <th className="num hide-sm">Spent to date</th>
                <th className="num">Previous draws</th>
                <th className="num">This draw</th>
                <th className="num">Drawn to date</th>
                <th className="num">%</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.label}</td>
                  <td className="num">{money(r.budget)}</td>
                  <td className="num hide-sm">{money(r.actual)}</td>
                  <td className="num">{money(r.previous)}</td>
                  <td className="num">
                    {editable ? (
                      <input
                        name={`amt_${r.id}`}
                        defaultValue={r.current}
                        inputMode="decimal"
                        className="right"
                        style={{ width: 110 }}
                        aria-label={`This draw for ${r.label}`}
                      />
                    ) : (
                      money(r.current)
                    )}
                  </td>
                  <td className="num">{money(r.toDate)}</td>
                  <td className="num">{r.budget > 0 ? `${Math.round((r.toDate / r.budget) * 100)}%` : "—"}</td>
                  <td className="num" style={r.balance < 0 ? { color: "var(--bad)" } : undefined}>{money(r.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{money(t("budget"))}</td>
                <td className="num hide-sm">{money(t("actual"))}</td>
                <td className="num">{money(t("previous"))}</td>
                <td className="num">{money(t("current"))}</td>
                <td className="num">{money(t("toDate"))}</td>
                <td className="num">{t("budget") > 0 ? `${Math.round((t("toDate") / t("budget")) * 100)}%` : "—"}</td>
                <td className="num">{money(t("balance"))}</td>
              </tr>
            </tfoot>
          </table>
          <table className="totals" style={{ maxWidth: 340, marginTop: "1rem" }}>
            <tbody>
              <tr><td>This draw</td><td className="num">{money(t("current"))}</td></tr>
              <tr><td>Retainage ({Number(draw.retainage_pct)}%)</td><td className="num">−{money(retainage)}</td></tr>
              <tr className="grand"><td>Amount requested</td><td className="num">{money(round2(t("current") - retainage))}</td></tr>
            </tbody>
          </table>
        </section>

        <section className="card no-print">
          <div className="form-grid">
            <label>Requested from (bank or client)<input name="payer" defaultValue={draw.payer ?? ""} /></label>
            <label>Draw date<input name="draw_date" type="date" defaultValue={draw.draw_date ?? ""} /></label>
            <label>Costs through<input name="period_end" type="date" defaultValue={draw.period_end ?? ""} /></label>
            <label>Retainage %<input name="retainage_pct" type="number" step="0.01" min="0" max="99" defaultValue={Number(draw.retainage_pct)} /></label>
            <label className="wide">Notes<textarea name="notes" defaultValue={draw.notes ?? ""} style={{ minHeight: "3rem" }} /></label>
          </div>
          <div style={{ marginTop: "0.75rem" }}>
            <button className="btn primary">Save draw</button>
          </div>
        </section>
      </form>

      {draw.status !== "funded" ? <section className="card no-print row">
        {draw.status === "draft" ? (
          <>
            <form action={setDrawStatus}>{hidden}<input type="hidden" name="to" value="submitted" /><button className="btn primary">Mark submitted</button></form>
            <form action={deleteDraw}>{hidden}<button className="btn danger">Delete draft</button></form>
          </>
        ) : null}
        {draw.status === "submitted" ? (
          <>
            <form action={setDrawStatus} className="row">
              {hidden}
              <input type="hidden" name="to" value="funded" />
              <input name="funded_amount" type="number" step="0.01" defaultValue={round2(t("current") - retainage)} aria-label="Amount funded" style={{ width: 140 }} />
              <input name="funded_date" type="date" aria-label="Date funded" />
              <button className="btn primary">Mark funded</button>
            </form>
            <form action={setDrawStatus}>{hidden}<input type="hidden" name="to" value="draft" /><button className="btn">Back to draft</button></form>
            <form action={setDrawStatus}>{hidden}<input type="hidden" name="to" value="void" /><button className="btn danger">Void</button></form>
          </>
        ) : null}
        {draw.status === "void" ? (
          <form action={setDrawStatus}>{hidden}<input type="hidden" name="to" value="draft" /><button className="btn">Back to draft</button></form>
        ) : null}
      </section> : null}
    </>
  );
}
