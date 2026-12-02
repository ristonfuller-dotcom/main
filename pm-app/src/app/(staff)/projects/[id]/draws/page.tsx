import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadBudget } from "@/lib/budget";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { createDraw } from "../../draw-actions";
import { ProjectTabs } from "../ProjectTabs";

export const metadata = { title: "Draws" };

const STATUS: Record<string, string> = { draft: "Draft", submitted: "Submitted", funded: "Funded", void: "Void" };
const BADGE: Record<string, string> = { draft: "draft", submitted: "sent", funded: "signed", void: "lost" };

export default async function DrawsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, lender").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [budget, { data: draws }, { data: lines }] = await Promise.all([
    loadBudget(supabase, id),
    supabase.from("draws").select("*").eq("project_id", id).order("number", { ascending: false }),
    supabase.from("draw_lines").select("draw_id, amount"),
  ]);
  const totalByDraw = new Map<string, number>();
  for (const l of lines ?? []) totalByDraw.set(l.draw_id as string, round2((totalByDraw.get(l.draw_id as string) ?? 0) + Number(l.amount)));
  const funded = round2((draws ?? []).filter((d) => d.status === "funded").reduce((s, d) => s + Number(d.funded_amount ?? 0), 0));
  const requested = round2((draws ?? []).filter((d) => d.status === "submitted" || d.status === "funded").reduce((s, d) => s + (totalByDraw.get(d.id) ?? 0), 0));
  const pending = round2((draws ?? []).filter((d) => d.status === "submitted").reduce((s, d) => s + (totalByDraw.get(d.id) ?? 0), 0));

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{project.name}</Link>
      </div>
      <div className="page-head">
        <h1>Draws</h1>
        <form action={createDraw}>
          <input type="hidden" name="project_id" value={id} />
          <button className="btn primary">New draw</button>
        </form>
      </div>
      <ProjectTabs id={id} active="draws" />
      {error ? <p className="error">{error}</p> : null}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Budget</div><div className="value">{money(budget.totals.budget)}</div></div>
        <div className="stat"><div className="label">Spent</div><div className="value">{money(budget.totals.actual)}</div></div>
        <div className="stat"><div className="label">Requested</div><div className="value">{money(requested)}</div></div>
        <div className="stat"><div className="label">Funded</div><div className="value">{money(funded)}</div></div>
        <div className="stat"><div className="label">Waiting on funding</div><div className="value">{money(pending)}</div></div>
        <div className="stat">
          <div className="label">Spent, not yet drawn</div>
          <div className="value">{money(round2(budget.totals.actual - requested))}</div>
        </div>
      </div>

      <section className="card table-wrap">
        {(draws ?? []).length === 0 ? (
          <p className="muted">
            No draws yet. A new draw starts with what you&apos;ve spent in each budget category but not drawn yet. Change
            any amount before you submit it.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Draw</th>
                <th>Date</th>
                <th>From</th>
                <th>Status</th>
                <th className="num">Requested</th>
                <th className="num">Funded</th>
              </tr>
            </thead>
            <tbody>
              {(draws ?? []).map((d) => (
                <tr key={d.id} className={d.status === "void" ? "dim" : ""}>
                  <td><Link href={`/projects/${id}/draws/${d.id}`}>Draw #{d.number}</Link></td>
                  <td>{date(d.draw_date)}</td>
                  <td>{d.payer ?? "—"}</td>
                  <td><span className={`badge ${BADGE[d.status]}`}>{STATUS[d.status]}</span></td>
                  <td className="num">{money(totalByDraw.get(d.id) ?? 0)}</td>
                  <td className="num">{d.funded_amount !== null ? `${money(d.funded_amount)} · ${date(d.funded_date)}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
