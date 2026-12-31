import { createClient } from "@/lib/supabase/server";
import { qboConfig } from "@/lib/qbo";
import { gatherBills, gatherInvoices } from "@/lib/qbo-sync";
import { ACCOUNT_GROUPS } from "@/lib/qbo-trades";
import { readQboNote } from "@/lib/qbo-note";
import { date } from "@/lib/format";
import { checkQbo, disconnectQbo, markExportedAsSent, saveQboSettings, sendToQuickBooks, setUpTradeAccounts } from "./qbo-actions";

type Status = { connected: boolean; connected_at?: string; expense_account?: string; income_item?: string; refresh_expires_at?: string; auto_send_bills?: boolean; costs_from?: string | null; job_ids?: string[]; use_locations?: boolean };

export async function QuickBooksSection({ isOwner, params }: { isOwner: boolean; params: Record<string, string | undefined> }) {
  const supabase = await createClient();
  const { data } = await supabase.rpc("qbo_status");
  const st = (data ?? { connected: false }) as Status;
  // A failed read shows a note here instead of breaking Settings. Sending checks again and stops on failure.
  const [bills, invoices] = await Promise.all([gatherBills(supabase, true).catch(() => null), gatherInvoices(supabase, true).catch(() => null)]);
  const unknown = !bills || !invoices;
  const picked = new Set(st.job_ids ?? []);
  // If the jobs can't be read, hide the form: saving it without them would unpick every job.
  const { data: jobs } = await supabase.from("projects").select("id, name, number, status").order("number");
  const pickable = jobs?.filter((j) => j.status !== "lost" || picked.has(j.id as string));
  const note = isOwner ? await readQboNote() : {};
  const config = qboConfig();
  const ready = !!config;
  const practice = !!config?.sandbox;
  const sent = params.qbo_sent?.split(",");

  return (
    <section className="card stack" id="quickbooks">
      <h2 style={{ margin: 0 }}>QuickBooks Online</h2>
      {params.qbo === "connected" && <p className="success">QuickBooks is connected.</p>}
      {params.qbo === "disconnected" && <p className="success">QuickBooks is disconnected.</p>}
      {params.qbo === "disconnected-here" && (
        <p className="success">Disconnected here. QuickBooks didn&apos;t confirm it, so also remove Job Manager under Apps in QuickBooks.</p>
      )}
      {params.qbo === "checked" && <p className="success">The link works.{note.company ? <> Company: <strong>{note.company}</strong>.</> : null}</p>}
      {note.missing && (
        <p className="error">QuickBooks has no {note.missing}. Add it in QuickBooks, or type a name it does have below and press Save.</p>
      )}
      {params.qbo_trades_missing && (
        <p className="notice">QuickBooks is missing {params.qbo_trades_missing} job account(s). Press &quot;Set up job accounts&quot; to add them.</p>
      )}
      {params.qbo_trades_made && <p className="success">Job accounts are set up. Added {params.qbo_trades_made}, renamed {params.qbo_trades_renamed ?? 0}.</p>}
      {practice && <p className="notice">Practice mode: this links to a pretend QuickBooks company. Nothing can be sent.</p>}
      {params.qbo === "failed" && <p className="error">Connecting to QuickBooks didn&apos;t work.</p>}
      {sent && <p className="success">Sent {sent[0]} bill(s) and {sent[1]} invoice(s) to QuickBooks.{sent[2] ? ` ${sent[2]} sub invoice(s) paid in QuickBooks are now marked paid here.` : ""}{sent[3] ? ` ${sent[3]} client payment(s) recorded from QuickBooks.` : ""}</p>}
      {params.qbo_marked && <p className="success">Marked {params.qbo_marked} item(s) as entered in QuickBooks.</p>}
      {note.error && <p className="error">{note.error}</p>}

      <p className="small muted" style={{ margin: 0 }}>
        The Job Manager runs the jobs; QuickBooks keeps the books. Approved sub invoices go over as bills and client invoices as invoices,
        each tagged to the job. You pay, receive and reconcile the bank in QuickBooks; once connected, payments made there show up here.
      </p>
      <p className="small" style={{ margin: 0 }}>
        {unknown ? (
          <span className="error">Couldn&apos;t check what&apos;s waiting to go to QuickBooks. Reload to try again.</span>
        ) : (
          <>
            Waiting to go to QuickBooks: <strong>{bills.length}</strong> approved sub invoice(s) as bills, and{" "}
            <strong>{invoices.length}</strong> client invoice(s).
          </>
        )}
      </p>

      {st.connected ? (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            Connected {date(st.connected_at)}. Automatic sending is {st.auto_send_bills ? "on" : "off"}.
            {st.refresh_expires_at ? ` Reconnect before ${date(st.refresh_expires_at)}.` : ""}
          </p>
          {isOwner && (
            <>
              <div className="row">
                {!practice && (
                  <form action={sendToQuickBooks}>
                    <button className="btn primary">Send to QuickBooks and check payments</button>
                  </form>
                )}
                <form action={checkQbo}><button className="btn">Check the link (sends nothing)</button></form>
                {ready && <a className="btn" href="/qbo/connect">Connect again</a>}
              </div>
              {!pickable ? <p className="error">Couldn&apos;t read the jobs. Reload to change these settings.</p> : <form action={saveQboSettings} className="row">
                <fieldset style={{ flexBasis: "100%" }}>
                  <legend>Jobs that go to QuickBooks</legend>
                  <div className="row">
                    {pickable.map((j) => (
                      <label key={j.id as string} className="check">
                        <input type="checkbox" name="job_ids" value={j.id as string} defaultChecked={picked.has(j.id as string)} /> #{j.number as number} {j.name as string}
                      </label>
                    ))}
                  </div>
                  <p className="small muted" style={{ margin: 0 }}>
                    Only these jobs&apos; bills and client invoices are sent. None picked = nothing is sent. When you add a job, any approved bills it
                    already has go over the next time you press Send, so add it after its old bills are settled in Yardi.
                  </p>
                </fieldset>
                <label>Account for sub bills with no known trade<input name="expense_account" defaultValue={st.expense_account} /></label>
                <label>Product/service for client invoices<input name="income_item" defaultValue={st.income_item} /></label>
                <label>Bring in costs from QuickBooks dated on or after<input type="date" name="costs_from" defaultValue={st.costs_from ?? ""} /></label>
                <p className="small muted" style={{ margin: 0, flexBasis: "100%" }}>
                  Pick the first day you stopped using Yardi. From then on, card charges, checks and bills entered in QuickBooks show up on the job
                  they&apos;re tagged to, so don&apos;t type them in here too. Blank = off. <a href="/quickbooks-costs">See QuickBooks costs</a>
                </p>
                <label className="check">
                  <input type="checkbox" name="auto_send_bills" defaultChecked={!!st.auto_send_bills} />
                  Send each sub bill to QuickBooks when I approve it (turn on after a test bill looks right)
                </label>
                <label className="check">
                  <input type="checkbox" name="use_locations" defaultChecked={!!st.use_locations} />
                  Put the job as the Location on each bill and client invoice, so QuickBooks can show a balance sheet for each job (turn on Location tracking in QuickBooks first)
                </label>
                <button className="btn">Save</button>
              </form>}
              <details>
                <summary>Job accounts</summary>
                <p className="small muted">
                  Each sub bill goes to its trade&apos;s account in QuickBooks, tagged to the job. Bills on a job for a client go to
                  &quot;Subcontractors&quot; instead. This button adds the ones QuickBooks doesn&apos;t have, with the same account type as
                  &quot;{st.expense_account}&quot;, and renames the ones still on an older name.
                </p>
                {ACCOUNT_GROUPS.map((g) => (
                  <p key={g.group} className="small muted"><strong>{g.group}:</strong> {g.accounts.map((a) => a.name).join("; ")}</p>
                ))}
                <form action={setUpTradeAccounts}><button className="btn">Set up job accounts</button></form>
              </details>
              <form action={disconnectQbo}><button className="btn danger small">Disconnect</button></form>
            </>
          )}
        </>
      ) : ready ? (
        isOwner ? (
          <div><a className="btn primary" href="/qbo/connect">Connect QuickBooks</a></div>
        ) : (
          <p className="small muted">The owner can connect QuickBooks here.</p>
        )
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          The direct link is built and turns on once there is an Intuit developer app (free) and the app runs online.
          Until then, download the files below and use QuickBooks&apos; own import (Settings → Import data → Bills or Invoices).
        </p>
      )}

      <div className="row">
        <a className="btn" href="/exports/qbo-bills">Download bills for QuickBooks (CSV)</a>
        <a className="btn" href="/exports/qbo-invoices">Download client invoices for QuickBooks (CSV)</a>
        {isOwner && bills && invoices && (bills.length > 0 || invoices.length > 0) && (
          <form action={markExportedAsSent}>
            <button className="btn small">I imported these, don&apos;t list them again</button>
          </form>
        )}
      </div>
    </section>
  );
}
