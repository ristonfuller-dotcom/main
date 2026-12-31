import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { CompanyMissing } from "@/components/CompanyMissing";
import { sendAllPackages } from "../../../bid-actions";

export const metadata = { title: "Review and send" };

type Scope = { id: string; title: string; trade: string | null; description: string | null; bid_due: string | null };

/** Last look before bid packages go out: what each sub will see, and who gets it. */
export default async function ReviewAndSendPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; pick?: string }>;
}) {
  const { id } = await params;
  const { error, pick } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: rows }, { data: docs }, { data: subs }] = await Promise.all([
    supabase.from("projects").select("id, name").eq("id", id).maybeSingle(),
    supabase.from("scopes").select("id, title, trade, description, bid_due").eq("project_id", id).eq("status", "draft").order("created_at"),
    supabase.from("documents").select("id, file_name, scope_id").eq("project_id", id).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("subs").select("id, name, email"),
  ]);
  if (!project) notFound();
  const drafts = (rows ?? []) as Scope[];
  const { data: invites } = drafts.length
    ? await supabase.from("scope_invites").select("scope_id, sub_id").in("scope_id", drafts.map((d) => d.id))
    : { data: [] };
  const sub = new Map((subs ?? []).map((x) => [x.id as string, x as { id: string; name: string; email: string | null }]));
  const jobDocs = (docs ?? []).filter((d) => !d.scope_id);
  const back = `/projects/${id}/scopes`;

  const items = drafts.map((d) => {
    const who = (invites ?? []).filter((i) => i.scope_id === d.id).map((i) => sub.get(i.sub_id as string)).filter(Boolean) as { id: string; name: string; email: string | null }[];
    const files = (docs ?? []).filter((x) => x.scope_id === d.id);
    const problems = [
      !who.length && "Nobody invited",
      !(d.description ?? "").trim() && "What's included is empty",
      !files.length && !jobDocs.length && "No plans or scope of work uploaded",
      !d.bid_due && "No due date",
    ].filter(Boolean) as string[];
    return { d, who, files, problems };
  });
  const isPicked = (sid: string) => (pick ? pick === sid : true);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> / <Link href={back}>Bids</Link>
      </div>
      <h1>Review and send</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        This is what each sub will see. Nothing has gone out yet. Fix anything that&apos;s off by opening the package, then come back here.
      </p>
      {error && <p className="error">{error}</p>}
      <CompanyMissing />

      {items.length === 0 ? (
        <section className="card">
          <p style={{ margin: 0 }}>No draft packages to send. <Link href={`${back}#add`}>Add trades to bid</Link> first.</p>
        </section>
      ) : (
        <form action={sendAllPackages}>
          <input type="hidden" name="project_id" value={id} />
          {items.map(({ d, who, files, problems }) => (
            <section key={d.id} className="card">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <label className="check" style={{ fontSize: "1.1rem", fontWeight: 600 }}>
                  <input type="checkbox" name="scope_ids" value={d.id} defaultChecked={isPicked(d.id) && who.length > 0} disabled={!who.length} />
                  {d.title}
                </label>
                <Link className="btn small" href={`${back}/${d.id}`}>Fill out / change</Link>
              </div>
              {problems.length > 0 && (
                <p className={who.length ? "notice small" : "error small"} style={{ margin: "0.5rem 0" }}>
                  {who.length ? "Check: " : "Can't send yet: "}
                  {problems.join(" · ")}
                </p>
              )}
              <div className="form-grid" style={{ marginTop: "0.5rem" }}>
                <div>
                  <div className="small muted">Goes to</div>
                  {who.length ? (
                    <ul className="doc-list">{who.map((w) => <li key={w.id}>{w.name}{w.email ? <span className="small muted"> · {w.email}</span> : <span className="small late"> · no email, can&apos;t sign in</span>}</li>)}</ul>
                  ) : (
                    <p className="small" style={{ margin: 0 }}>Nobody. Open the package and tick who gets it.</p>
                  )}
                </div>
                <div>
                  <div className="small muted">Bids due</div>
                  <p style={{ margin: 0 }}>{d.bid_due ? date(d.bid_due) : "—"}</p>
                </div>
                <div className="wide">
                  <div className="small muted">What&apos;s included</div>
                  <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{d.description || <span className="muted">Empty</span>}</p>
                </div>
                <div className="wide">
                  <div className="small muted">Files they&apos;ll see</div>
                  {files.length + jobDocs.length === 0 ? (
                    <p className="small" style={{ margin: 0 }}>None</p>
                  ) : (
                    <ul className="doc-list">
                      {files.map((f) => <li key={f.id as string}><a href={`/files/${f.id}`} target="_blank" rel="noopener noreferrer">📄 {f.file_name as string}</a> <span className="small muted">(this package)</span></li>)}
                      {jobDocs.map((f) => <li key={f.id as string}><a href={`/files/${f.id}`} target="_blank" rel="noopener noreferrer">📄 {f.file_name as string}</a> <span className="small muted">(whole job)</span></li>)}
                    </ul>
                  )}
                </div>
              </div>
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
              Sent packages show up in each sub&apos;s portal with the plans. You can pull one back to draft later if you need to change it.
            </p>
          </section>
        </form>
      )}
    </>
  );
}
