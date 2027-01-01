import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { aiEnabled } from "@/lib/ai-writeup";
import { date, money } from "@/lib/format";
import { clearStale, type PlanFile } from "@/lib/plan-reader";
import { itemLine, needsLook, tradeKey, type PlanItem, type PlanResult } from "@/lib/plan-scopes";
import { missingTrades, pastCosts, pastItems, type PastPackage } from "@/lib/plan-history";
import { loadPastCosts, loadPastPackages } from "@/lib/plan-history-load";
import type { JobSummary } from "@/lib/cost-history";
import { AllTrades } from "@/components/AllTrades";
import { PastCosts } from "@/components/PastCosts";
import { PlanReadWait } from "@/components/PlanReadWait";
import { makeFromPlans, readPlans } from "../../../plan-actions";

export const metadata = { title: "Drafts from the plans" };

type Read = { id: string; status: string; files: PlanFile[]; result: PlanResult | null; used: string[]; error: string | null; cost_cents: number | null; created_at: string };

/** Claude reads the plans and drafts a scope per trade. The owner edits, ticks, and only then are draft packages made. */
export default async function FromPlansPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const me = await requireStaff();
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, project_type").eq("id", id).maybeSingle();
  if (!project) notFound();
  await clearStale(id);
  const [{ data: docs }, { data: reads }, { data: scopes }] = await Promise.all([
    supabase.from("documents").select("id, file_name, size_bytes, content_type").eq("project_id", id).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("plan_reads").select("id, status, files, result, used, error, cost_cents, created_at").eq("project_id", id).order("created_at", { ascending: false }).limit(5),
    supabase.from("scopes").select("title, trade, status").eq("project_id", id),
  ]);
  const list = (reads ?? []) as Read[];
  const reading = list.find((r) => r.status === "reading");
  const ready = list.find((r) => r.status === "ready" && r.result);
  const [jobs, packages] = ready && !reading ? await Promise.all([loadPastCosts(supabase, id), loadPastPackages(supabase, id)]) : [[], []];
  const failed = list[0]?.status === "failed" ? list[0] : null;
  const pdfs = (docs ?? []).filter((d) => d.content_type === "application/pdf");
  const back = `/projects/${id}/scopes`;
  const owner = me.role === "owner";

  const picker = !owner ? (
    <p className="muted" style={{ margin: 0 }}>Only an owner can start a reading, because each one costs money.</p>
  ) : !aiEnabled() ? (
    <p className="muted" style={{ margin: 0 }}>Reading plans needs the Anthropic API key, which isn&apos;t set up here.</p>
  ) : !pdfs.length ? (
    <p style={{ margin: 0 }}>No plan PDFs on this job yet. <Link href={back}>Upload the plans</Link> first.</p>
  ) : (
    <form action={readPlans} className="stack">
      <input type="hidden" name="project_id" value={id} />
      <div className="stack" style={{ gap: "0.35rem" }}>
        {pdfs.map((d) => (
          <label key={d.id as string} className="check">
            <input type="checkbox" name="doc_ids" value={d.id as string} defaultChecked />
            <span>{d.file_name as string} <span className="small muted">{(Number(d.size_bytes) / 1024 / 1024).toFixed(1)} MB</span></span>
          </label>
        ))}
      </div>
      <div><button className={`btn${ready ? "" : " primary"}`}>Read these plans</button></div>
      <p className="small muted" style={{ margin: 0 }}>
        Most sets should cost under $1 and can never cost more than $5.30. It comes out of Jarvis&apos;s monthly AI cap. The plans go to Anthropic (Claude) to be read.
      </p>
    </form>
  );

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> / <Link href={back}>Bids</Link>
      </div>
      <h1>Drafts from the plans</h1>
      <p className="muted" style={{ marginTop: 0 }}>Claude reads the plans and writes a draft scope for each trade. You fix it, tick what you want, and it becomes a draft bid package. Nothing goes to subs from here.</p>
      {error && <p className="error">{error}</p>}
      {failed && !error && <p className="error">{failed.error}</p>}
      {reading ? <PlanReadWait since={reading.created_at} /> : !ready ? <section className="card">{picker}</section> : null}
      {ready && !reading && (
        <>
          <Drafts read={ready} projectId={id} docIds={new Set((docs ?? []).map((d) => d.id as string))} scopes={(scopes ?? []) as { title: string; trade: string | null; status: string }[]} jobs={jobs} packages={packages} buildingType={(project.project_type as string | null) ?? null} />
          <details className="card">
            <summary>Plans changed? Read them again</summary>
            <div style={{ marginTop: "0.75rem" }}>{picker}</div>
          </details>
        </>
      )}
    </>
  );
}

type DraftsProps = {
  read: Read;
  projectId: string;
  docIds: Set<string>;
  scopes: { title: string; trade: string | null; status: string }[];
  jobs: JobSummary[];
  packages: PastPackage[];
  buildingType: string | null;
};

function Drafts({ read, projectId, docIds, scopes, jobs, packages, buildingType }: DraftsProps) {
  const { sheets, missing, questions, trades } = read.result!;
  const bySheet = new Map(sheets.map((s) => [s.number, s]));
  const used = new Set(read.used.map(tradeKey));
  const hard = sheets.filter((s) => s.readable !== "yes");
  const state = (trade: string): "used" | "out" | "draft" | "new" => {
    const same = scopes.filter((s) => tradeKey(s.trade || s.title) === tradeKey(trade));
    if (!same.length) return "new";
    if (used.has(tradeKey(trade))) return "used";
    return same.some((s) => s.status === "draft") ? "draft" : "out";
  };
  const sheetLink = (n: string) => {
    const s = bySheet.get(n);
    const file = s && read.files[s.file - 1];
    if (!s || !file || !docIds.has(file.id)) return <span key={n} className="badge">{n}</span>;
    return <a key={n} className="badge" href={`/files/${file.id}#page=${s.page}`} target="_blank" rel="noopener noreferrer" title={`${s.title} (${file.name}, page ${s.page})`}>{n}</a>;
  };
  const flags = (i: PlanItem) => (
    <>
      {i.sheets.map(sheetLink)}
      {i.unknownSheets.length > 0 && <span className="badge lost">Check: no sheet {i.unknownSheets.join(", ")} in this set</span>}
      {i.sheets.length === 0 && i.unknownSheets.length === 0 && <span className="badge lost">No sheet named</span>}
      {i.basis === "not_shown" && <span className="badge open">Quantity not on plans</span>}
      {i.basis === "counted" && <span className="badge open">Counted by Claude</span>}
    </>
  );
  const left = missingTrades([...trades.map((t) => t.trade), ...scopes.map((s) => s.trade || s.title)], jobs);
  const open = trades.filter((t) => ["new", "draft"].includes(state(t.trade))).length;

  return (
    <>
      <p className="small muted">
        {trades.length} trades from {sheets.length} sheets in {read.files.map((f) => f.name).join(", ")}, read {date(read.created_at)}.
        {read.cost_cents != null ? ` Cost ${money(Number(read.cost_cents) / 100)}.` : ""} Claude can miss things or get them wrong: check it against the plans.
      </p>
      {missing.length > 0 && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Sheets missing from this set</h2>
          <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>{missing.map((m, i) => <li key={i}><strong>{m.sheet}</strong>{m.why ? `: ${m.why}` : ""}</li>)}</ul>
        </section>
      )}
      {(questions.length > 0 || hard.length > 0) && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Ask the designer</h2>
          <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>
            {questions.map((q, i) => <li key={i}>{q}</li>)}
            {hard.length > 0 && <li>Hard to read: {hard.map((s) => s.number).join(", ")}. Look at {hard.length === 1 ? "that sheet" : "those sheets"} yourself, or ask for a cleaner PDF.</li>}
          </ul>
        </section>
      )}
      {left.length > 0 && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Past jobs paid for these, but they aren&apos;t in the drafts</h2>
          <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>{left.map((t) => <li key={t.trade}><strong>{t.title}</strong> <span className="muted">({t.jobs.join(", ")})</span></li>)}</ul>
          <p className="small muted" style={{ margin: "0.5rem 0 0" }}>If this job needs one, <Link href={`/projects/${projectId}/scopes#add`}>add the trade</Link>.</p>
        </section>
      )}
      <form action={makeFromPlans}>
        <input type="hidden" name="project_id" value={projectId} />
        <input type="hidden" name="read_id" value={read.id} />
        {(read.result!.sizes ?? []).length > 0 && (
          <section className="card plan-trade">
            <label>Building sizes on the plans, sent at the top of every package
              <textarea name="sizes" rows={2} defaultValue={read.result!.sizes!.join("; ")} />
            </label>
          </section>
        )}
        {open > 1 && <section className="card plan-trade"><AllTrades /></section>}
        {trades.map((t, ti) => {
          const st = state(t.trade);
          const locked = st === "used" || st === "out";
          const flagged = t.items.filter((i) => i.basis === "counted" || needsLook(i)).length;
          const past = locked ? [] : pastItems(t.trade, [...t.items.map((i) => i.text), ...t.gaps], packages);
          return (
            <section key={t.trade} className="card plan-trade">
              <label className="check" style={{ fontSize: "1.1rem", fontWeight: 600 }}>
                <input type="checkbox" name={`t_${ti}`} data-trade defaultChecked={!locked} disabled={locked} />
                {t.title}
              </label>
              <div className="small muted">
                {st === "used" ? "Already made into a package." : st === "out" ? "Already out for bids, so it's left alone." : st === "draft" ? "You have a draft for this trade. These go underneath what's there. " : ""}
                {!locked && `${t.items.length} item${t.items.length === 1 ? "" : "s"}${flagged ? `, ${flagged} to check` : ""}${t.gaps.length ? `, ${t.gaps.length} not on the plans` : ""}${past.length ? `, ${past.length} from past jobs` : ""}`}
              </div>
              {!locked && (
                <details>
                  <summary className="small">Check and edit</summary>
                  <div className="stack" style={{ marginTop: "0.5rem" }}>
                    <textarea name={`s_${ti}`} rows={2} defaultValue={t.summary} aria-label={`${t.title}: summary`} />
                    {t.items.map((i, n) => (
                      <div key={n} className="plan-item">
                        <input type="checkbox" name={`i_${ti}_${n}`} defaultChecked={!needsLook(i)} aria-label={`Keep: ${i.text}`} />
                        <div>
                          <textarea name={`x_${ti}_${n}`} rows={2} defaultValue={itemLine(i)} aria-label="Scope line" />
                          <div className="row plan-flags">{flags(i)}</div>
                          {(i.detail ?? []).length > 0 && (
                            <details className="small muted">
                              <summary>What this line covers ({i.detail!.length})</summary>
                              <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>{i.detail!.map((d, k) => <li key={k}>{d}</li>)}</ul>
                            </details>
                          )}
                        </div>
                      </div>
                    ))}
                    {(t.notes ?? []).length > 0 && (
                      <label className="small">Notes, sent as one line
                        <textarea name={`n_${ti}`} rows={2} defaultValue={t.notes!.join("; ")} />
                      </label>
                    )}
                    {t.gaps.length > 0 && (
                      <>
                        <strong className="small">Not on the plans. Tick any you want the subs to see.</strong>
                        {t.gaps.map((g, n) => (
                          <div key={n} className="plan-item">
                            <input type="checkbox" name={`g_${ti}_${n}`} aria-label={`Tell subs: ${g}`} />
                            <textarea name={`y_${ti}_${n}`} rows={2} defaultValue={g} aria-label="Not on the plans" />
                          </div>
                        ))}
                      </>
                    )}
                    {past.length > 0 && (
                      <>
                        <strong className="small">From your past jobs, not on these plans. Your last job&apos;s lines are ticked; untick any this job doesn&apos;t need.</strong>
                        {past.map((g, n) => (
                          <div key={n} className="plan-item">
                            <input type="checkbox" name={`p_${ti}_${n}`} defaultChecked={g.last} aria-label={`Add: ${g.label}`} />
                            <div>
                              <textarea name={`q_${ti}_${n}`} rows={2} defaultValue={g.label} aria-label="From a past job" />
                              <div className="small muted">From {g.jobs.join(", ")}</div>
                            </div>
                          </div>
                        ))}
                      </>
                    )}
                    <PastCosts costs={pastCosts(t.trade, jobs, buildingType)} />
                  </div>
                </details>
              )}
            </section>
          );
        })}
        {open > 0 && (
          <section className="card stack">
            <div className="row">
              <label>Bids due<input name="bid_due" type="date" /></label>
              <label className="check"><input type="checkbox" name="invite_matching" defaultChecked /> Line up my subs in each trade</label>
            </div>
            <div><button className="btn primary">Make draft packages</button></div>
            <p className="small muted" style={{ margin: 0 }}>Nothing is sent. Each ticked trade becomes a draft you can still change, and goes out only from Review and send.</p>
          </section>
        )}
      </form>
    </>
  );
}
