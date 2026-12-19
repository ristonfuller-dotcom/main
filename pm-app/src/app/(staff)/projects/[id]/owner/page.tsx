import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { KIND_LABEL, type OwnerContract, type OwnerRequest } from "@/lib/owner-portal";
import { ProjectTabs } from "../ProjectTabs";
import { closeOwnerRequest, requestToChangeOrder, setFileShared, uploadOwnerFiles } from "../../owner-actions";

export const metadata = { title: "Owner portal" };

type Doc = { id: string; file_name: string; doc_kind: string; created_at: string; shared_with_client: boolean; daily_log_id: string | null };

export default async function OwnerPortalStaffPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; shared?: string }>;
}) {
  const { id } = await params;
  const { error, shared } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, client_id, contract_price").eq("id", id).maybeSingle();
  if (!project) notFound();
  const clientId = project.client_id as string | null;
  const [{ data: client }, { data: logins }, { data: contract }, { data: reqs }, { data: docs }, { data: cos }] = await Promise.all([
    clientId ? supabase.from("clients").select("id, name, email").eq("id", clientId).maybeSingle() : Promise.resolve({ data: null }),
    clientId ? supabase.from("profiles").select("id").eq("client_id", clientId) : Promise.resolve({ data: [] }),
    supabase.from("owner_contracts").select("*").eq("project_id", id).maybeSingle(),
    supabase.from("owner_requests").select("*").eq("project_id", id).order("created_at", { ascending: false }),
    supabase
      .from("documents")
      .select("id, file_name, doc_kind, created_at, shared_with_client, daily_log_id")
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .limit(500),
    supabase.from("change_orders").select("id, status").eq("project_id", id),
  ]);
  const c = contract as OwnerContract | null;
  const requests = (reqs ?? []) as OwnerRequest[];
  const open = requests.filter((r) => r.status === "open");
  const all = (docs ?? []) as Doc[];
  const sharedDocs = all.filter((d) => d.shared_with_client);
  const photos = all.filter((d) => !d.shared_with_client && d.daily_log_id && d.doc_kind === "photo").slice(0, 24);
  const waitingCos = (cos ?? []).filter((x) => x.status === "sent").length;
  const owner = client as { id: string; name: string; email: string | null } | null;

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <h1>Owner portal</h1>
      <ProjectTabs id={id} active="owner" />
      {error && <p className="error">{error}</p>}
      {shared && <p className="success">Shared. The owner sees it under Photos and files.</p>}

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Owner</h2>
        {owner ? (
          <p style={{ margin: 0 }}>
            <Link href={`/clients/${owner.id}`}>{owner.name}</Link>{" "}
            <span className="small muted">
              {owner.email
                ? (logins ?? []).length
                  ? `· has signed in to the owner portal as ${owner.email}`
                  : `· not signed in yet. Open their page to send an invite.`
                : "· no email yet, so they can't sign in"}
            </span>
          </p>
        ) : (
          <p className="notice" style={{ margin: 0 }}>
            This job has no owner yet. Pick one in Overview &gt; Edit details (add them under More &gt; Clients first).
          </p>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          The owner sees: their contract, change orders you send, invoices you send, the schedule, selections, and files you share below.
          Never your costs, subs or sub prices.
        </p>
      </section>

      <section className="card stack">
        <div className="row">
          <h2 style={{ margin: 0 }}>Owner contract</h2>
          <span className="spacer" />
          <Link className="btn primary" href={`/projects/${id}/owner/contract`}>
            {c ? "Open contract" : "Make the owner contract"}
          </Link>
        </div>
        {c ? (
          <p style={{ margin: 0 }}>
            {KIND_LABEL[c.kind]}
            {c.amount > 0 ? `, ${money(c.amount)}` : ""} ·{" "}
            {c.signed_at ? (
              <span className="badge signed">Signed {date(c.signed_at)} by {c.signed_name}</span>
            ) : c.sent_at ? (
              <span className="badge sent">Sent {date(c.sent_at)}, waiting for the owner</span>
            ) : (
              <span className="badge draft">Draft</span>
            )}
          </p>
        ) : (
          <p className="muted" style={{ margin: 0 }}>No owner contract yet.</p>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          Change orders: <Link href={`/projects/${id}/change-orders`}>{waitingCos ? `${waitingCos} waiting for the owner` : "open the list"}</Link>
        </p>
      </section>

      <section className="card stack" id="requests">
        <h2 style={{ margin: 0 }}>The owner asked for {open.length ? <span className="badge open">{open.length} open</span> : null}</h2>
        {requests.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nothing yet. Owners use &ldquo;Ask for a change&rdquo; in their portal.</p> : null}
        {requests.map((r) => (
          <div key={r.id} className="stack" style={{ borderTop: "1px solid var(--line, #e5e5e5)", paddingTop: 8, gap: 6 }}>
            <div className="row">
              <strong>{r.title}</strong>
              <span className="small muted">{date(r.created_at)}</span>
              <span className="spacer" />
              {r.status === "done" ? (
                r.change_order_id ? (
                  <Link href={`/projects/${id}/change-orders/${r.change_order_id}`}>Change order made</Link>
                ) : (
                  <span className="badge done">Closed</span>
                )
              ) : null}
            </div>
            {r.details ? <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{r.details}</p> : null}
            {r.staff_note ? <p className="small muted" style={{ margin: 0 }}>Your answer: {r.staff_note}</p> : null}
            {r.status === "open" ? (
              <div className="row">
                <form action={requestToChangeOrder}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="request_id" value={r.id} />
                  <button className="btn primary small">Make a change order</button>
                </form>
                <form action={closeOwnerRequest} className="row">
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="request_id" value={r.id} />
                  <input name="staff_note" placeholder="Answer for the owner (optional)" aria-label="Answer for the owner" />
                  <button className="btn small">Close</button>
                </form>
              </div>
            ) : null}
          </div>
        ))}
      </section>

      <section className="card stack" id="files">
        <h2 style={{ margin: 0 }}>Photos and files the owner sees</h2>
        <form action={uploadOwnerFiles} className="row">
          <input type="hidden" name="project_id" value={id} />
          <input type="file" name="files" multiple accept="application/pdf,image/jpeg,image/png,image/heic" aria-label="Files to share" />
          <button className="btn">Share with owner</button>
        </form>
        {sharedDocs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing shared yet.</p>
        ) : (
          <table>
            <tbody>
              {sharedDocs.map((d) => (
                <tr key={d.id}>
                  <td><a href={`/files/${d.id}`} target="_blank" rel="noreferrer">{d.file_name}</a></td>
                  <td className="small muted">{d.doc_kind === "photo" ? "Photo" : "File"} · {date(d.created_at)}</td>
                  <td className="right">
                    <form action={setFileShared}>
                      <input type="hidden" name="project_id" value={id} />
                      <input type="hidden" name="doc_id" value={d.id} />
                      <input type="hidden" name="share" value="0" />
                      <button className="btn small">Stop sharing</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {photos.length ? (
          <>
            <h3 style={{ marginBottom: 0 }}>Daily log photos (not shared)</h3>
            <div className="owner-photos">
              {photos.map((d) => (
                <form key={d.id} action={setFileShared} className="owner-photo">
                  <a href={`/files/${d.id}`} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/files/${d.id}`} alt={d.file_name} loading="lazy" />
                  </a>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="doc_id" value={d.id} />
                  <input type="hidden" name="share" value="1" />
                  <button className="btn small">Share</button>
                </form>
              ))}
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}
