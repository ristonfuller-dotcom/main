import Link from "next/link";
import { date, localDate, todayLocal } from "@/lib/format";
import { OWNER_STATUS, type OwnerJob, type OwnerPhoto, type OwnerUpdate } from "@/lib/owner-portal";
import { walkStanding } from "@/lib/owner-walkthrough";
import { OwnerMoney } from "./OwnerMoney";
import { OwnerProgress, OwnerSteps } from "./OwnerSchedule";

export type OwnerContact = { name: string | null; phone: string | null; email: string | null } | null;

export function OwnerPhotos({ photos }: { photos: OwnerPhoto[] }) {
  if (!photos.length) return null;
  return (
    <div className="owner-photos">
      {photos.map((d) => (
        <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noreferrer" className="owner-photo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/files/${d.id}`} alt={`Job photo, ${date(localDate(d.created_at))}`} loading="lazy" />
        </a>
      ))}
    </div>
  );
}

function Update({ u }: { u: OwnerUpdate }) {
  return (
    <div className="stack owner-update">
      <div className="small muted">{date(localDate(u.created_at))}</div>
      <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{u.body}</p>
      <OwnerPhotos photos={u.photos} />
    </div>
  );
}

/** One job on the owner's Home page. Also shown to staff as the preview. */
export function OwnerHome({ j, contact }: { j: OwnerJob; contact: OwnerContact }) {
  const status = OWNER_STATUS[j.status];
  const now = j.tasks.filter((t) => t.state === "now");
  const next = j.tasks.filter((t) => t.state === "next").slice(0, 3);
  const [latest, ...older] = j.updates;
  const phone = contact?.phone?.trim();
  const email = contact?.email?.trim();
  return (
    <div className="stack" style={{ marginBottom: "2rem" }}>
      <div className="row">
        <div>
          <h1 style={{ margin: 0 }}>{j.name}</h1>
          {j.address ? <div className="small muted">{j.address}</div> : null}
        </div>
        <span className="spacer" />
        {status ? <span className={`badge ${j.status === "bidding" ? "lead" : j.status}`}>{status}</span> : null}
      </div>

      {j.needs.length ? (
        <section className="card stack owner-needs">
          <h2 style={{ margin: 0 }}>Needs you ({j.needs.length})</h2>
          {j.needs.map((n) => (
            <div key={n.key} className="row owner-need">
              <div style={{ flex: 1, minWidth: 200 }}>
                <strong>{n.label}</strong>
                <div className="small muted">{n.detail}</div>
              </div>
              <Link className="btn primary" href={n.href}>{n.button}</Link>
            </div>
          ))}
        </section>
      ) : (
        <p className="success" style={{ margin: 0 }}>You&apos;re all caught up. Nothing needs you right now.</p>
      )}

      <div className="owner-home">
        <section className="card stack">
          <h2 style={{ margin: 0 }}>How the job is going</h2>
          <OwnerProgress j={j} />
          {j.tasks.length === 0 ? <p className="muted" style={{ margin: 0 }}>Your builder hasn&apos;t shared the schedule yet.</p> : null}
          {now.length ? (
            <div>
              <h3>Under way now</h3>
              <OwnerSteps tasks={now} />
            </div>
          ) : null}
          {next.length ? (
            <div>
              <h3>Coming up</h3>
              <OwnerSteps tasks={next} />
            </div>
          ) : null}
          {j.tasks.length ? <div className="small"><Link href="/portal/schedule">Full schedule</Link></div> : null}
        </section>

        <section className="card stack">
          <h2 style={{ margin: 0 }}>{latest || !j.photos.length ? "Latest from your builder" : "Latest photos"}</h2>
          {latest ? <Update u={latest} /> : j.photos.length ? <OwnerPhotos photos={j.photos.slice(0, 4)} /> : <p className="muted" style={{ margin: 0 }}>Updates and photos will show up here.</p>}
          {older.length ? (
            <details>
              <summary className="small">Earlier updates ({older.length})</summary>
              {older.map((u) => <Update key={u.id} u={u} />)}
            </details>
          ) : null}
          {j.photos.length ? <div className="small"><Link href="/portal/files">All photos and files</Link></div> : null}
        </section>

        {j.walk ? (
          <section className="card stack">
            <div className="row">
              <h2 style={{ margin: 0 }}>Walk-through list</h2>
              <span className="spacer" />
              <span className={`badge ${j.walk.signed_at ? "signed" : "open"}`}>{walkStanding(j.walk)}</span>
            </div>
            {j.walk.signed_at ? null : (
              <p style={{ margin: 0 }}>
                {j.walk.walk_on && j.walk.walk_on >= todayLocal() ? <>We&apos;ll walk the building together on <strong>{date(j.walk.walk_on)}</strong>. </> : null}
                Anything that isn&apos;t right goes on this list, and we fix it before closing.
              </p>
            )}
            <div><Link className="btn" href="/portal/walk-through">{j.walk.signed_at ? "See the list" : "See the list or add to it"}</Link></div>
          </section>
        ) : null}

        <section className="card stack">
          <h2 style={{ margin: 0 }}>Your contract</h2>
          <OwnerMoney
            m={j.money}
            signedNote={j.contract?.signed_at ? `signed ${date(localDate(j.contract.signed_at))}` : null}
            proposed={j.contract && !j.contract.signed_at && j.contract.amount > 0 ? j.contract.amount : null}
          />
          <div className="row small">
            <Link href="/portal/contract">Contract</Link>
            <Link href="/portal/change-orders">Change orders</Link>
            {j.invoices.some((i) => i.status !== "void") ? <Link href="/portal/invoices">Invoices</Link> : null}
          </div>
        </section>

        <section className="card stack">
          <h2 style={{ margin: 0 }}>Questions or changes</h2>
          <p style={{ margin: 0 }}>Ask here and your answer stays with the job. A change that affects the price comes back as a change order for you to sign before that work starts.</p>
          <div className="row">
            <Link className="btn" href={`/portal/ask?job=${j.id}`}>Ask a question</Link>
            <Link className="btn" href={`/portal/ask?job=${j.id}&kind=change`}>Ask for a change</Link>
          </div>
          {phone || email ? (
            <p className="small" style={{ margin: 0 }}>
              Need someone right away? {phone ? <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>Call {phone}</a> : null}
              {phone && email ? " or " : null}
              {email ? <a href={`mailto:${email}`}>email {email}</a> : null}
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}
