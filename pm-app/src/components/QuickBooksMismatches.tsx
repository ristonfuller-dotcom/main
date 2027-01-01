import { bringInPayments, checkMismatchesNow, hideMismatch, linkMismatch } from "@/app/(staff)/settings/qbo-actions";
import { qboLink } from "@/lib/qbo-costs";
import type { Mismatch } from "@/lib/qbo-mismatch";
import { createClient } from "@/lib/supabase/server";

/** What doesn't agree with QuickBooks. Nothing at all when everything does. Owners only. */
export async function QuickBooksMismatches() {
  const { data, error } = await (await createClient()).from("qbo_mismatches").select("*").eq("hidden", false).order("title");
  if (error) return <p className="error">Couldn&apos;t load the QuickBooks differences. Reload to try again.</p>;
  const rows = (data ?? []) as Mismatch[];
  if (!rows.length) return null;
  return (
    <section className="card" id="quickbooks">
      <div className="page-head" style={{ margin: 0 }}>
        <h2 style={{ margin: 0 }}>Doesn&apos;t match QuickBooks <span className="small muted">{rows.length}</span></h2>
        <form action={checkMismatchesNow}><button className="btn small">Check again</button></form>
      </div>
      <ul className="today-list">
        {rows.map((m) => (
          <li key={m.key} className="today-item" style={{ flexWrap: "wrap" }}>
            <div className="grow" style={{ flexBasis: "16rem" }}>
              <div><strong>{m.title}</strong></div>
              <div>{m.problem}</div>
              <div className="small muted">{m.fix}</div>
            </div>
            <div className="row">
              {m.kind === "link" && <form action={linkMismatch}><input type="hidden" name="key" value={m.key} /><button className="btn small primary">Link them</button></form>}
              {m.kind === "paid" && <form action={bringInPayments}><button className="btn small primary">Bring in payments</button></form>}
              {m.qbo_id && <a className="btn small" href={qboLink(`Bill:${m.qbo_id}`)} target="_blank" rel="noreferrer">Open in QuickBooks</a>}
              <form action={hideMismatch}><input type="hidden" name="key" value={m.key} /><button className="btn small">This is fine</button></form>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
