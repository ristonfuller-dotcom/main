import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ChangeList } from "@/components/BidChanges";
import { movesPrice } from "@/lib/bid-changes";
import { pendingBidChanges } from "@/lib/bid-changes-load";
import { sendBidChanges, skipBidChange } from "../../../bid-actions";

export const metadata = { title: "Tell the bidders" };

/** Last look before bidders hear what changed: one notice, one email per sub. */
export default async function TellBiddersPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; pick?: string }> }) {
  const { id } = await params;
  const { error, pick } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const pending = await pendingBidChanges(supabase, id);
  const back = `/projects/${id}/scopes`;
  // Plans for the whole job change every package: opening one still ticks the others that got the same file.
  const files = new Set(pending.find((p) => p.scopeId === pick)?.items.map((i) => i.doc_id).filter(Boolean));
  const ticked = (scopeId: string) => !pick || pick === scopeId || !!pending.find((p) => p.scopeId === scopeId)?.items.some((i) => i.doc_id && files.has(i.doc_id));

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> / <Link href={back}>Bids</Link>
      </div>
      <h1>Tell the bidders</h1>
      {error && <p className="error">{error}</p>}
      {pending.length === 0 ? (
        <section className="card"><p style={{ margin: 0 }}>Bidders know about everything. <Link href={back}>Back to Bids</Link></p></section>
      ) : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Each sub gets one email with their changes. Bids already in are marked &ldquo;Old plans&rdquo; until the sub keeps or changes their price.
          </p>
          <form action={sendBidChanges} id="tell">
            <input type="hidden" name="project_id" value={id} />
          </form>
          {pending.map((p) => (
            <section key={p.scopeId} className="card">
              <input form="tell" type="hidden" name={`no_${p.scopeId}`} value={p.changeNo} />
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <label className="check" style={{ fontSize: "1.1rem", fontWeight: 600 }}>
                  <input form="tell" type="checkbox" name="scope_ids" value={p.scopeId} defaultChecked={ticked(p.scopeId)} />
                  {p.title}
                </label>
                <form action={skipBidChange}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="id" value={p.scopeId} />
                  <input type="hidden" name="told" value={JSON.stringify(p.now)} />
                  <button className="btn small">No need to tell them</button>
                </form>
              </div>
              <ChangeList items={p.items} />
              {!movesPrice(p.items) && <p className="small muted" style={{ margin: "0.25rem 0" }}>Only the due date moved, so bids already in still count.</p>}
              <div className="small" style={{ marginTop: "0.5rem" }}>
                <span className="muted">Goes to: </span>
                {p.bidders.map((b, n) => (
                  <span key={b.id}>{n ? ", " : ""}{b.name}{b.email ? "" : <span className="late"> (no email, call them)</span>}</span>
                ))}
              </div>
            </section>
          ))}
          <section className="card stack">
            <label>
              Anything to add? (optional)
              <textarea form="tell" name="note" rows={3} maxLength={2000} placeholder="e.g. The kitchen island moved, see sheet A2.1" />
            </label>
            <div className="row">
              <button form="tell" className="btn primary">Send to bidders</button>
              <Link className="btn" href={pick ? `${back}/${pick}` : back}>Not yet, go back</Link>
            </div>
          </section>
        </>
      )}
    </>
  );
}
