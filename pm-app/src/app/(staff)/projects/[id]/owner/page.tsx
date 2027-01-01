import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, localDate, money, todayLocal } from "@/lib/format";
import { finishOf, ownerBehind, ownerRows, subInName, type ShareRow, type StaffTask } from "@/lib/owner-schedule";
import { contractFinish, KIND_LABEL, type PortalCO, type OwnerContract, type OwnerRequest } from "@/lib/owner-portal";
import type { WalkthroughRow } from "@/lib/owner-walkthrough";
import { WalkthroughStaff, type PunchItem } from "@/components/WalkthroughStaff";
import { ProjectTabs } from "../ProjectTabs";
import { answerOwnerRequest, deleteOwnerUpdate, postOwnerUpdate, requestToChangeOrder, setFileShared, updateOwnerSchedule, uploadOwnerFiles } from "../../owner-actions";

export const metadata = { title: "Owner portal" };

type Doc = { id: string; file_name: string; doc_kind: string; created_at: string; shared_with_client: boolean; daily_log_id: string | null; owner_update_id: string | null };

const DONE: Record<string, string> = {
  schedule: "Updated. The owner sees this schedule now.",
  schedule_emailed: "Updated and emailed. The owner sees this schedule now.",
  update: "Posted. The owner sees it on their Home page.",
  update_emailed: "Posted and emailed. The owner sees it on their Home page.",
  answered: "Answered. The owner sees it under Questions and changes. It wasn't emailed.",
  answered_emailed: "Answered and emailed.",
  closed: "Closed without an answer.",
  walk_open: "Open. The owner sees the walk-through list and can add to it.",
  walk_date: "Saved the day.",
  walk_closed: "Closed. The owner doesn't see the list anymore. The items are still on your punch list.",
  walk_added: "Added to the walk-through list.",
  walk_saved: "Saved.",
  walk_ready: "Done. The owner can check the list and sign off.",
  walk_signed: "Signed off.",
  removed: "Update removed, and its photos aren't shared anymore.",
};

const span = (a: string | null, b: string | null) => (!a || !b ? "No dates" : a === b ? date(a) : `${date(a)} to ${date(b)}`);

export default async function OwnerPortalStaffPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; shared?: string; done?: string }>;
}) {
  const { id } = await params;
  const { error, shared, done } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, client_id, contract_price").eq("id", id).maybeSingle();
  if (!project) notFound();
  const clientId = project.client_id as string | null;
  const [{ data: client }, { data: logins }, { data: contract }, { data: reqs }, { data: docs }, { data: cos }, { data: taskData }, { data: shareData }, { data: subData }, { data: updData }, { data: walk }, { data: punch }] = await Promise.all([
    clientId ? supabase.from("clients").select("id, name, email").eq("id", clientId).maybeSingle() : Promise.resolve({ data: null }),
    clientId ? supabase.from("profiles").select("id").eq("client_id", clientId) : Promise.resolve({ data: [] }),
    supabase.from("owner_contracts").select("*").eq("project_id", id).maybeSingle(),
    supabase.from("owner_requests").select("*").eq("project_id", id).order("created_at", { ascending: false }),
    supabase
      .from("documents")
      .select("id, file_name, doc_kind, created_at, shared_with_client, daily_log_id, owner_update_id")
      .eq("project_id", id)
      .order("created_at", { ascending: false })
      .limit(500),
    supabase.from("change_orders").select("id, status, days_change").eq("project_id", id),
    supabase.from("schedule_tasks").select("id, name, start_date, end_date, status, sub_id").eq("project_id", id).order("start_date").order("sort"),
    supabase.from("owner_schedule").select("*").eq("project_id", id),
    supabase.from("subs").select("id, name").order("name"),
    supabase.from("owner_updates").select("id, body, created_at").eq("project_id", id).order("created_at", { ascending: false }),
    supabase.from("owner_walkthroughs").select("*").eq("project_id", id).maybeSingle(),
    supabase.from("todos").select("id, title, location, assigned_sub_id, done_at, done_by_name, owner_shown, owner_added, owner_note").eq("project_id", id).eq("kind", "punch").order("created_at"),
  ]);
  const c = contract as OwnerContract | null;
  const requests = (reqs ?? []) as OwnerRequest[];
  const open = requests.filter((r) => r.status === "open");
  const all = (docs ?? []) as Doc[];
  const sharedDocs = all.filter((d) => d.shared_with_client);
  const photos = all.filter((d) => !d.shared_with_client && d.daily_log_id && d.doc_kind === "photo").slice(0, 24);
  const waitingCos = (cos ?? []).filter((x) => x.status === "sent").length;
  const rows = ownerRows((taskData ?? []) as StaffTask[], (shareData ?? []) as ShareRow[], todayLocal());
  const behind = ownerBehind(rows);
  const subNames = (subData ?? []).map((x) => x.name as string);
  const finish = finishOf(rows.filter((r) => r.shown).map((r) => r.task));
  const promised = contractFinish(c?.finish_date, (cos ?? []) as Pick<PortalCO, "days_change" | "status">[]);
  const daysLate = finish && promised ? Math.round((Date.parse(finish) - Date.parse(promised)) / 86400000) : 0;
  const updates = (updData ?? []) as { id: string; body: string; created_at: string }[];
  const owner = client as { id: string; name: string; email: string | null } | null;

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <div className="page-head">
        <h1>Owner portal</h1>
        <Link className="btn" href={`/projects/${id}/owner/preview`}>See what the owner sees</Link>
      </div>
      <ProjectTabs id={id} active="owner" />
      {error && <p className="error">{error}</p>}
      {done && DONE[done] ? <p className="success">{DONE[done]}</p> : null}
      {shared && <p className="success">Shared. The owner sees it under Photos and files.</p>}

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Owner</h2>
        <p className="small muted" style={{ margin: 0 }}>Who this job is for. If you&apos;re building it to sell, that&apos;s your buyer. Invoices stay out of their portal until you send one.</p>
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
          The owner sees: their contract, change orders and invoices you send, the schedule, updates and walk-through list you open below, selections, and files you share.
          Never your budget, costs, profit, subs, notes or slack.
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

      <section className="card stack" id="schedule">
        <div className="row">
          <h2 style={{ margin: 0 }}>Schedule the owner sees</h2>
          <span className="spacer" />
          {behind.count ? <span className="badge open">{behind.count} not sent yet</span> : behind.shared ? <span className="badge signed">Up to date</span> : null}
        </div>
        {rows.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No tasks yet. Add them on the <Link href={`/projects/${id}/schedule`}>Schedule tab</Link>, then pick what the owner sees here.
          </p>
        ) : (
          <form action={updateOwnerSchedule} className="stack">
            <input type="hidden" name="project_id" value={id} />
            <p className="small muted" style={{ margin: 0 }}>
              You keep one schedule. When dates move, the owner keeps seeing the old ones until you press Update the owner. Finished and under way show on their own.
            </p>
            {daysLate > 0 ? (
              <p className="notice" style={{ margin: 0 }}>
                These dates finish {date(finish)}. That&apos;s {daysLate} day{daysLate === 1 ? "" : "s"} after the finish in the contract ({date(promised)}, approved change orders included).
              </p>
            ) : null}
            <div className="table-wrap">
              <table className="owner-pick">
                <thead>
                  <tr><th>Show</th><th>What the owner sees it called</th><th>Your dates</th><th>Owner sees now</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const sub = r.shown ? subInName(r.name, subNames) : null;
                    return (
                      <tr key={r.task.id}>
                        <td>
                          <input type="hidden" name="task_ids" value={r.task.id} />
                          <input type="checkbox" name={`show_${r.task.id}`} defaultChecked={r.shown} aria-label={`Show ${r.task.name} to the owner`} />
                        </td>
                        <td>
                          <input name={`name_${r.task.id}`} defaultValue={r.name} maxLength={200} aria-label={`Owner's name for ${r.task.name}`} />
                          {sub ? <div className="small crit-note">This names a sub ({sub}). Rename it?</div> : null}
                          {r.name !== r.task.name ? <div className="small muted">On your schedule: {r.task.name}</div> : null}
                        </td>
                        <td className="nowrap">{r.task.status === "done" ? "Done" : span(r.task.start_date, r.task.end_date)}</td>
                        <td>
                          {r.share?.shared_at ? (
                            <>
                              {r.task.status === "done" ? "Finished" : span(r.share.shared_start, r.share.shared_end)}
                              {r.datesChanged ? <div className="small crit-note">Old dates</div> : null}
                              {r.nameChanged ? <div className="small crit-note">Old name: {r.share.shared_name}</div> : null}
                              {r.passed && !r.datesChanged ? <div className="small crit-note">This date has gone by. Mark it done or move it on the Schedule tab.</div> : null}
                            </>
                          ) : (
                            <span className="muted">{r.share && !r.share.shown ? "Hidden" : "Not sent yet"}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="row">
              <button className="btn primary">{behind.shared ? "Update the owner" : "Send the owner this schedule"}</button>
              <label className="check small"><input type="checkbox" name="email" /> Email them too</label>
            </div>
          </form>
        )}
      </section>

      <section className="card stack" id="updates">
        <h2 style={{ margin: 0 }}>Job updates</h2>
        <form action={postOwnerUpdate} className="stack">
          <input type="hidden" name="project_id" value={id} />
          <label>
            A line or two on how it&apos;s going
            <textarea name="body" rows={2} required maxLength={4000} placeholder="e.g. Roof is on and the windows go in next week." />
          </label>
          <label>
            Photos (optional)
            <input type="file" name="photos" multiple accept="image/jpeg,image/png,image/heic" />
          </label>
          <div className="row">
            <button className="btn primary">Post update</button>
            <label className="check small"><input type="checkbox" name="email" defaultChecked /> Email them too</label>
          </div>
        </form>
        {updates.map((u) => {
          const n = all.filter((d) => d.owner_update_id === u.id && d.shared_with_client).length;
          return (
            <div key={u.id} className="row owner-ask">
              <div style={{ flex: 1, minWidth: 200 }}>
                <div className="small muted">{date(localDate(u.created_at))}{n ? ` · ${n} photo${n === 1 ? "" : "s"}` : ""}</div>
                <div style={{ whiteSpace: "pre-wrap" }}>{u.body}</div>
              </div>
              <form action={deleteOwnerUpdate}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="id" value={u.id} />
                <button className="btn small">Remove</button>
              </form>
            </div>
          );
        })}
      </section>

      <WalkthroughStaff projectId={id} w={walk as WalkthroughRow | null} punch={(punch ?? []) as PunchItem[]} subs={(subData ?? []) as { id: string; name: string }[]} />

      <section className="card stack" id="requests">
        <h2 style={{ margin: 0 }}>Questions and changes from the owner {open.length ? <span className="badge open">{open.length} open</span> : null}</h2>
        {requests.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nothing yet. Owners ask questions and ask for changes in their portal.</p> : null}
        {requests.map((r) => (
          <div key={r.id} className="stack" style={{ borderTop: "1px solid var(--line, #e5e5e5)", paddingTop: 8, gap: 6 }}>
            <div className="row">
              <span className="badge draft">{r.kind === "question" ? "Question" : "Change"}</span>
              <strong>{r.title}</strong>
              <span className="small muted">{date(localDate(r.created_at))}</span>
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
              <>
                {r.kind === "change" ? (
                  <form action={requestToChangeOrder}>
                    <input type="hidden" name="project_id" value={id} />
                    <input type="hidden" name="request_id" value={r.id} />
                    <button className="btn primary small">Make a change order</button>
                  </form>
                ) : null}
                <form action={answerOwnerRequest} className="row">
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="request_id" value={r.id} />
                  <input
                    name="staff_note"
                    required={r.kind === "question"}
                    maxLength={4000}
                    style={{ flex: 1, minWidth: 200 }}
                    placeholder={r.kind === "question" ? "Your answer (emailed to the owner)" : "Or answer without one (emailed to the owner)"}
                    aria-label="Answer for the owner"
                  />
                  <button className="btn small">{r.kind === "question" ? "Send answer" : "Close"}</button>
                </form>
              </>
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
