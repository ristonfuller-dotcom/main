import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { AllTrades } from "@/components/AllTrades";
import { inviteStatus, type InviteRow } from "@/components/BidFollowUp";
import { CompanyMissing } from "@/components/CompanyMissing";
import { ScopeSheet } from "@/components/ScopeSheet";
import { sendAllPackages } from "../../../bid-actions";

export const metadata = { title: "Review and send" };

type Scope = { id: string; title: string; trade: string | null; description: string | null; bid_due: string | null; status: string };
type Sub = { id: string; name: string; email: string | null };
type Item = { scope_id: string; label: string; is_alternate: boolean };

/** Last look before bid packages go out: what each sub will see, who gets it, and what already went out. */
export default async function ReviewAndSendPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; pick?: string }>;
}) {
  const { id } = await params;
  const { error, ok, pick } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: rows }, { data: docs }, { data: subs }] = await Promise.all([
    supabase.from("projects").select("id, name").eq("id", id).maybeSingle(),
    supabase.from("scopes").select("id, title, trade, description, bid_due, status").eq("project_id", id).in("status", ["draft", "bidding"]).order("created_at"),
    supabase.from("documents").select("id, file_name, scope_id").eq("project_id", id).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("subs").select("id, name, email"),
  ]);
  if (!project) notFound();
  const all = (rows ?? []) as Scope[];
  const drafts = all.filter((s) => s.status === "draft");
  const out = all.filter((s) => s.status === "bidding");
  const ids = all.map((s) => s.id);
  const [{ data: inviteRows }, { data: itemRows }, { data: bidRows }, { data: mailRows }] = ids.length
    ? await Promise.all([
        supabase.from("scope_invites").select("scope_id, sub_id, sent_at, viewed_at, response, responded_at, response_note").in("scope_id", ids),
        supabase.from("scope_items").select("scope_id, label, is_alternate").in("scope_id", ids).order("sort"),
        supabase.from("sub_bids").select("scope_id, sub_id, status").in("scope_id", ids),
        supabase.from("email_log").select("sub_id, created_at, status, dedupe_key").eq("project_id", id).order("created_at"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];
  const invites = (inviteRows ?? []) as (InviteRow & { scope_id: string })[];
  const scopeItems = (itemRows ?? []) as Item[];
  const sub = new Map((subs ?? []).map((x) => [x.id as string, x as Sub]));
  const jobDocs = (docs ?? []).filter((d) => !d.scope_id);
  const back = `/projects/${id}/scopes`;

  // Where each sub stands with a package that went out: when, by email or not, and what they did.
  const sentList = (scopeId: string) => {
    const went = invites.filter((i) => i.scope_id === scopeId && i.sent_at && sub.has(i.sub_id));
    if (!went.length) return null;
    return (
      <ul className="sent-list">
        {went.map((i) => {
          const mail = (mailRows ?? []).filter((m) => m.sub_id === i.sub_id && /^invite/.test(String(m.dedupe_key)) && String(m.dedupe_key).includes(scopeId)).at(-1);
          const st = inviteStatus(i, (bidRows ?? []).some((b) => b.scope_id === scopeId && b.sub_id === i.sub_id && b.status !== "withdrawn"));
          return (
            <li key={i.sub_id}>
              <strong>{sub.get(i.sub_id)!.name}</strong>: sent {date(i.sent_at)}
              {mail?.status === "sent" ? "" : <span className="late"> (in their portal, but no email went out)</span>}{" "}
              {st.label === "Sent, not opened" ? <span className="muted small">Not opened yet</span> : <span className={`badge ${st.badge}`}>{st.label}</span>}
            </li>
          );
        })}
      </ul>
    );
  };

  const items = drafts.map((d) => {
    const mine = invites.filter((i) => i.scope_id === d.id);
    const who = mine.map((i) => sub.get(i.sub_id)).filter(Boolean) as Sub[];
    const had = new Set(mine.filter((i) => i.sent_at).map((i) => i.sub_id));
    const files = (docs ?? []).filter((x) => x.scope_id === d.id);
    // The same trade already out to the same sub in another package.
    const twin = out.find((o) => (o.trade ?? o.title).toLowerCase() === (d.trade ?? d.title).toLowerCase() && invites.some((i) => i.scope_id === o.id && who.some((w) => w.id === i.sub_id)));
    const twinSubs = twin ? who.filter((w) => invites.some((i) => i.scope_id === twin.id && i.sub_id === w.id)).map((w) => w.name) : [];
    const lines = scopeItems.filter((i) => i.scope_id === d.id);
    const problems = [
      !who.length && "Nobody is picked to get it",
      !lines.length && "The scope has no lines",
      !d.bid_due && "No due date",
    ].filter(Boolean) as string[];
    // Everyone on it already has it: don't send it again unless somebody ticks it.
    const allHad = who.length > 0 && who.every((w) => had.has(w.id));
    return { d, who, had, files, lines, problems, twin, twinSubs, ticked: pick ? pick === d.id : who.length > 0 && !allHad && !twin };
  });

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> / <Link href={back}>Bids</Link>
      </div>
      <h1>Review and send</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        This is exactly what each sub will see. Nothing goes out until you press Send at the bottom.
      </p>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      {items.length > 0 && jobDocs.length === 0 && (
        <p className="error">
          <strong>No plans on this job yet.</strong> Subs would get these with no drawings. <Link href={`${back}#plans`}>Add the plans</Link>, and they go with every trade by themselves.
        </p>
      )}
      <CompanyMissing />

      {items.length === 0 ? (
        <section className="card">
          <p style={{ margin: 0 }}>{out.length ? "Everything is sent. Nothing is waiting here." : <>Nothing to send yet. <Link href={`${back}#add`}>Add trades to bid</Link> first.</>}</p>
        </section>
      ) : (
        <form action={sendAllPackages}>
          <input type="hidden" name="project_id" value={id} />
          {items.filter((i) => i.who.length).length > 1 && <section className="card"><AllTrades /></section>}
          {items.map(({ d, who, had, files, lines, problems, twin, twinSubs, ticked }) => (
            <section key={d.id} className="card">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <label className="check" style={{ fontSize: "1.1rem", fontWeight: 600 }}>
                  <input type="checkbox" name="scope_ids" data-trade value={d.id} defaultChecked={ticked && who.length > 0} disabled={!who.length} />
                  {d.title}
                </label>
                <div className="row">
                  <span className={`badge ${had.size ? "viewed" : "draft"}`}>{had.size ? "Sent before, pulled back" : "Not sent"}</span>
                  <Link className="btn small" href={`${back}/${d.id}`}>Change</Link>
                </div>
              </div>
              {problems.length > 0 && (
                <p className={who.length ? "notice small" : "error small"} style={{ margin: "0.5rem 0" }}>
                  {who.length ? "Check: " : "Can't send yet: "}
                  {problems.join(" · ")}
                </p>
              )}
              {twin && (
                <p className="notice small" style={{ margin: "0.5rem 0" }}>
                  <strong>Already sent:</strong> {twinSubs.join(", ")} already ha{twinSubs.length === 1 ? "s" : "ve"} <Link href={`${back}/${twin.id}`}>{twin.title}</Link> from this job. Tick this one only if you want them to get both.
                </p>
              )}
              {had.size > 0 && (
                <div className="notice small" style={{ margin: "0.5rem 0" }}>
                  {sentList(d.id)}
                  <label className="check" style={{ marginTop: "0.4rem" }}>
                    <input type="checkbox" name={`again_${d.id}`} /> Email them again to say it&apos;s updated
                  </label>
                  <div className="muted">Left unticked, they see it in their portal again but get no second email.</div>
                </div>
              )}
              <div className="form-grid" style={{ marginTop: "0.5rem" }}>
                <div>
                  <div className="small muted">Goes to</div>
                  {who.length ? (
                    <ul className="sent-list">{who.map((w) => <li key={w.id}>{w.name}{w.email ? <div className="small muted">{w.email}</div> : <div className="small late">No email, can&apos;t sign in</div>}</li>)}</ul>
                  ) : (
                    <p className="small" style={{ margin: 0 }}>Nobody. <Link href={`${back}/${d.id}`}>Pick who gets it</Link>.</p>
                  )}
                </div>
                <div>
                  <div className="small muted">Bids due</div>
                  <p style={{ margin: 0 }}>{d.bid_due ? date(d.bid_due) : "—"}</p>
                </div>
                <div>
                  <div className="small muted">Plans and files</div>
                  {jobDocs.length === 0 && <p className="small late" style={{ margin: 0 }}>No plans attached</p>}
                  <ul className="sent-list">
                    {[...jobDocs, ...files].map((f) => <li key={f.id as string}><a href={`/files/${f.id}`} target="_blank" rel="noopener noreferrer">{f.file_name as string}</a>{f.scope_id ? <span className="small muted"> (only this trade)</span> : null}</li>)}
                  </ul>
                </div>
              </div>
              <details style={{ marginTop: "0.75rem" }} open={items.length <= 3}>
                <summary>Scope of work ({lines.length} line{lines.length === 1 ? "" : "s"})</summary>
                <div style={{ marginTop: "0.5rem" }}><ScopeSheet description={d.description} items={lines} pdf={`/exports/scope/${d.id}`} /></div>
              </details>
            </section>
          ))}

          <section className="card stack">
            <label className="check">
              <input type="checkbox" name="confirm" required /> I checked these. Send the ticked packages to the subs listed.
            </label>
            <div className="row">
              <button className="btn primary">Send ticked packages</button>
              <Link className="btn" href={back}>Not yet, go back</Link>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Each sub gets an email and sees it in their portal with the plans. You can pull one back later if you need to change it.
            </p>
          </section>
        </form>
      )}

      {out.length > 0 && (
        <>
          <h2>Already sent</h2>
          {out.map((s) => (
            <section key={s.id} className="card">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <strong style={{ fontSize: "1.1rem" }}>{s.title}</strong>
                <div className="row">
                  <span className="badge signed">Sent</span>
                  <Link className="btn small" href={`${back}/${s.id}`}>Open or send again</Link>
                </div>
              </div>
              {sentList(s.id) ?? <p className="small late" style={{ margin: 0 }}>Out for bids, but nobody is invited.</p>}
              {s.bid_due && <div className="small muted">Bids due {date(s.bid_due)}</div>}
            </section>
          ))}
        </>
      )}
    </>
  );
}
