import { clientAddWalkthrough, clientReopenWalkthrough, clientSignWalkthrough } from "@/app/portal/actions";
import { date, localDate, todayLocal } from "@/lib/format";
import type { OwnerJob } from "@/lib/owner-portal";
import { walkReady, walkStanding } from "@/lib/owner-walkthrough";

/** One job's walk-through list the way its owner sees it. Also shown to staff as the preview. */
export function OwnerWalkthrough({ j }: { j: OwnerJob }) {
  const w = j.walk;
  if (!w) return null;
  if (w.signed_at) {
    const items = w.signed_items ?? [];
    return (
      <section className="card stack">
        <h2 style={{ margin: 0 }}>{j.name}</h2>
        <p className="success" style={{ margin: 0 }}>Signed off by {w.signed_name} on {date(localDate(w.signed_at))}.</p>
        {items.length ? (
          <ul className="owner-steps">
            {items.map((i, n) => (
              <li key={n}><span>{i.title}{i.location ? <span className="small muted"> · {i.location}</span> : null}</span><span className="badge signed">Fixed</span></li>
            ))}
          </ul>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Nothing was on the list.</p>
        )}
      </section>
    );
  }
  const ready = walkReady(w);
  return (
    <>
      <section className="card stack">
        <div className="row">
          <h2 style={{ margin: 0 }}>{j.name}</h2>
          <span className="spacer" />
          <span className="badge open">{walkStanding(w)}</span>
        </div>
        {w.walk_on && w.walk_on >= todayLocal() ? <p style={{ margin: 0 }}>We&apos;ll walk the building together on <strong>{date(w.walk_on)}</strong>.</p> : null}
        <p className="small muted" style={{ margin: 0 }}>This is everything left to fix before closing. If something is marked fixed but isn&apos;t right, send it back.</p>
        {w.items.length ? (
          <ul className="owner-steps">
            {w.items.map((i) => (
              <li key={i.id}>
                <span>
                  {i.title}
                  <span className="small muted">{i.location ? ` · ${i.location}` : ""}{i.owner_added ? " · You added this" : ""}</span>
                  {!i.done && i.owner_note ? <span className="small muted" style={{ display: "block" }}>You said: {i.owner_note}</span> : null}
                </span>
                {i.done ? <span className="badge signed">Fixed</span> : <span className="badge open">Working on it</span>}
                {i.done ? (
                  <details className="owner-notright">
                    <summary className="small">Not right yet?</summary>
                    <form action={clientReopenWalkthrough} className="row">
                      <input type="hidden" name="id" value={i.id} />
                      <input name="note" maxLength={1000} placeholder="What's still wrong?" aria-label={`What's still wrong with ${i.title}`} style={{ flex: 1, minWidth: 180 }} />
                      <button className="btn small">Send it back</button>
                    </form>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      {ready ? (
        <form action={clientSignWalkthrough} className="card stack owner-needs">
          <h2 style={{ margin: 0 }}>Sign off on the list</h2>
          <input type="hidden" name="project_id" value={j.id} />
          <label>Your full name<input name="signer_name" required autoComplete="name" /></label>
          <label className="check small"><input type="checkbox" name="agree" required /> I checked the list and everything on it is finished. Typing my name is my signature.</label>
          <div><button className="btn primary">Sign off</button></div>
        </form>
      ) : null}
      <form action={clientAddWalkthrough} className="card stack">
        <h2 style={{ margin: 0 }}>Add something you noticed</h2>
        <input type="hidden" name="project_id" value={j.id} />
        <label>One thing per line<textarea name="titles" rows={3} required placeholder={"Scratch on the office door\nOutlet by the sink doesn't work"} /></label>
        <label>Where (optional)<input name="location" maxLength={200} placeholder="Upstairs bathroom" /></label>
        <div><button className="btn primary">Add to the list</button></div>
      </form>
    </>
  );
}
