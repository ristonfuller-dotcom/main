import { addWalkthroughItems, changeWalkthroughItem, closeWalkthrough, openWalkthrough, signWalkthroughInPerson, walkthroughReady } from "@/app/(staff)/projects/owner-actions";
import { date, localDate } from "@/lib/format";
import type { WalkthroughRow } from "@/lib/owner-walkthrough";

export type PunchItem = {
  id: string; title: string; location: string | null; assigned_sub_id: string | null; done_at: string | null; done_by_name: string | null;
  owner_shown: boolean; owner_added: boolean; owner_note: string | null;
};

/** The walk-through list on a job's Owner portal tab: what's left before closing. */
export function WalkthroughStaff({ projectId, w, punch, subs }: { projectId: string; w: WalkthroughRow | null; punch: PunchItem[]; subs: { id: string; name: string }[] }) {
  const items = punch.filter((t) => t.owner_shown);
  const others = punch.filter((t) => !t.owner_shown && !t.done_at);
  const left = items.filter((t) => !t.done_at).length;
  const job = <input type="hidden" name="project_id" value={projectId} />;
  const subSelect = (val: string | null, extra?: { label: string }) => (
    <select name="assigned_sub_id" defaultValue={val ?? ""} aria-label={extra?.label}>
      <option value="">Us</option>
      {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
  const change = (t: PunchItem, to: string, label: string) => (
    <form action={changeWalkthroughItem}>
      {job}<input type="hidden" name="id" value={t.id} /><input type="hidden" name="to" value={to} />
      <button className="btn small">{label}</button>
    </form>
  );
  if (w?.signed_at) {
    return (
      <section className="card stack" id="walk">
        <h2 style={{ margin: 0 }}>Walk-through list</h2>
        <p className="success" style={{ margin: 0 }}>{w.signed_name} signed off on {date(localDate(w.signed_at))}. Everything on it was finished.</p>
        {w.signed_items?.length ? (
          <details>
            <summary className="small">What was on it ({w.signed_items.length})</summary>
            <ul>{w.signed_items.map((i, n) => <li key={n}>{i.title}{i.location ? ` (${i.location})` : ""}</li>)}</ul>
          </details>
        ) : null}
      </section>
    );
  }
  return (
    <section className="card stack" id="walk">
      <div className="row">
        <h2 style={{ margin: 0 }}>Walk-through list</h2>
        <span className="spacer" />
        {w ? <span className={`badge ${left ? "open" : w.ready_at ? "sent" : "signed"}`}>{left ? `${left} left` : w.ready_at ? "Waiting for them to sign off" : "All done"}</span> : <span className="badge draft">Not open to them yet</span>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        What&apos;s left to fix before closing. Once it&apos;s open, the owner sees each item and whether it&apos;s fixed, and can add their own. They never see who fixes it. A sub you pick gets it in their portal.
      </p>
      {items.map((t) => (
        <div key={t.id} className="row owner-ask">
          <div style={{ flex: 1, minWidth: 200 }}>
            <strong>{t.title}</strong>
            <div className="small muted">
              {[t.location, t.owner_added ? "The owner added this" : null, t.done_at ? `Done ${date(localDate(t.done_at))}${t.done_by_name ? ` by ${t.done_by_name}` : ""}` : null].filter(Boolean).join(" · ")}
            </div>
            {!t.done_at && t.owner_note ? <div className="small crit-note">The owner says it isn&apos;t right yet: {t.owner_note}</div> : null}
          </div>
          {t.done_at ? null : (
            <form action={changeWalkthroughItem} className="row">
              {job}<input type="hidden" name="id" value={t.id} /><input type="hidden" name="to" value="sub" />
              {subSelect(t.assigned_sub_id, { label: `Who fixes ${t.title}` })}
              <button className="btn small">Set</button>
            </form>
          )}
          {t.done_at ? change(t, "open", "Not done") : change(t, "done", "Done")}
          {t.owner_added ? null : change(t, "hide", "Take off")}
        </div>
      ))}
      <form action={addWalkthroughItems} className="stack">
        {job}
        <label>Add items, one per line<textarea name="titles" rows={2} required placeholder={"Touch up paint by the front door\nAdjust the overhead door"} /></label>
        <div className="row">
          <label>Where<input name="location" maxLength={200} placeholder="Shop" /></label>
          <label>Who fixes it{subSelect(null)}</label>
          <button className="btn">Add</button>
        </div>
      </form>
      {others.length ? (
        <details>
          <summary className="small">Already on your punch list ({others.length}), the owner doesn&apos;t see these</summary>
          {others.map((t) => (
            <div key={t.id} className="row owner-ask"><div style={{ flex: 1 }}>{t.title}{t.location ? <span className="small muted"> · {t.location}</span> : null}</div>{change(t, "show", "Put on the list")}</div>
          ))}
        </details>
      ) : null}
      <form action={openWalkthrough} className="row owner-ask">
        {job}
        <label>Day you walk it together<input type="date" name="walk_on" defaultValue={w?.walk_on ?? ""} /></label>
        <label className="check small"><input type="checkbox" name="email" defaultChecked={!w} /> Email them</label>
        <button className={`btn ${w ? "" : "primary"}`}>{w ? "Save the day" : "Open the list to the owner"}</button>
      </form>
      {w && !left ? (
        <div className="row owner-ask">
          {w.ready_at ? null : <form action={walkthroughReady}>{job}<button className="btn primary">Ask them to check it and sign off</button></form>}
          <form action={signWalkthroughInPerson} className="row">
            {job}
            <input name="signer_name" required placeholder="Their full name" aria-label="Owner's full name" />
            <button className="btn">They&apos;re here: sign off now</button>
          </form>
        </div>
      ) : null}
      {w ? <form action={closeWalkthrough}>{job}<button className="btn small">Close the list to the owner</button></form> : null}
    </section>
  );
}
