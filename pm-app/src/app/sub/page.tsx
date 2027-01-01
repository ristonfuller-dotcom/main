import Link from "next/link";
import { date, money } from "@/lib/format";
import { daysUntil, loadPortal, whenText } from "@/lib/sub-portal";
import { setMyTodoDone } from "./actions";

export const metadata = { title: "Home" };

type Step = { key: string; tone: "bad" | "do" | "info"; title: string; detail: string; href: string; cta: string };

/**
 * Sub home: one numbered "Do this next" list, in the order that gets them paid
 * (paperwork, contracts, waivers, fixes, then bids), then this week's work.
 */
export default async function SubHome({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const { error, done } = await searchParams;
  const p = await loadPortal();
  const { today } = p;

  const steps: Step[] = [];
  if (p.billingLocked) {
    steps.push({
      key: "paperwork",
      tone: "bad",
      title: "Update your paperwork",
      detail: `Still needed: ${p.paper.missing.join("; ")}. No invoice can be sent or paid until this is done.`,
      href: "/sub/paperwork",
      cta: "Update paperwork",
    });
  }
  if (p.needsRegistration) {
    steps.push({
      key: "registration",
      tone: "info",
      title: "Add your contractor registration number",
      detail: "It's on your State of Alaska registration certificate. If your work doesn't need one, say so there.",
      href: "/sub/paperwork#registration",
      cta: "Add it",
    });
  }
  for (const c of p.toSign) {
    steps.push({
      key: `sign-${c.id}`,
      tone: "do",
      title: `Sign your contract: ${c.title}`,
      detail: `${p.jobName.get(c.project_id) ?? ""} · ${money(c.amount)} · You got the work. Sign before you send invoices.`,
      href: `/sub/contracts/${c.id}#sign`,
      cta: "Read and sign",
    });
  }
  for (const x of p.changes) {
    steps.push({
      key: `change-${x.id}`,
      tone: "do",
      title: `Change to your contract: ${x.title}`,
      detail: `${p.contractTitle.get(x.subcontract_id) ?? ""} · ${Number(x.sub_change) > 0 ? "adds" : "takes off"} ${money(Math.abs(Number(x.sub_change)))}. It counts only if you agree.`,
      href: `/sub/contracts/${x.subcontract_id}#changes`,
      cta: "Say yes or no",
    });
  }
  if (p.waivers.length) {
    const n = p.waivers.length;
    steps.push({
      key: "waivers",
      tone: "do",
      title: `Sign ${n} lien waiver${n === 1 ? "" : "s"}`,
      detail: `We filled ${n === 1 ? "it" : "them"} in for you. ${p.waivers.map(({ i }) => `${i.is_retainage_release ? "Retainage" : `#${i.invoice_no ?? "?"}`} ${money(Number(i.amount) - Number(i.retainage_held ?? 0))}`).join(", ")}. Your next payment waits until they're signed.`,
      href: "/sub/money#waivers",
      cta: "Sign waivers",
    });
  }
  for (const i of p.rejected.slice(0, 3)) {
    steps.push({
      key: `rej-${i.id}`,
      tone: "do",
      title: `Invoice #${i.invoice_no ?? "?"} was sent back`,
      detail: `${p.jobName.get(i.project_id) ?? ""} · ${money(i.amount)}${i.reject_reason ? ` · Reason: ${i.reject_reason}` : ""}. Send a corrected invoice.`,
      href: "/sub/money#invoice",
      cta: "Send a new one",
    });
  }
  // Direct deposit: ask once they have work with us, and nudge while the bank form is out.
  if (p.pay.pay_method === "ach" && p.pay.ach_status === "invited") {
    steps.push({
      key: "pay",
      tone: "do",
      title: "Add your bank for direct deposit",
      detail: "QuickBooks (Intuit) emailed you a secure form. Fill it in, then tap \"I added my bank\".",
      href: "/sub/money#pay",
      cta: "Finish setup",
    });
  } else if (!p.pay.pay_method && p.contracts.length > 0) {
    steps.push({
      key: "pay",
      tone: "info",
      title: "Get paid by direct deposit?",
      detail: "Free, lands in your bank 3 to 5 business days after we pay. No checks to deposit.",
      href: "/sub/money#pay",
      cta: "Choose how I get paid",
    });
  }
  for (const s of p.toBid) {
    const late = s.bid_due ? daysUntil(s.bid_due, today) < 0 : false;
    steps.push({
      key: `bid-${s.id}`,
      tone: late ? "info" : "do",
      title: `Bid ${s.title}`,
      detail: `${p.jobName.get(s.project_id) ?? ""}${s.bid_due ? ` · Bids due ${date(s.bid_due)} (${whenText(s.bid_due, today)})` : ""}`,
      href: `/sub/scopes/${s.id}`,
      cta: "See plans and bid",
    });
  }

  const soon = p.tasks.filter((t) => t.start_date && t.end_date && t.end_date >= today && daysUntil(t.start_date, today) <= 14);
  const canBill = p.billable.length > 0 && !p.paper.blocked;

  return (
    <>
      <h1>Home</h1>
      {error && <p className="error">{error}</p>}
      {done && <p className="success">Marked done. Thanks.</p>}

      <section className="card stack" aria-labelledby="next-h">
        <h2 id="next-h" style={{ margin: 0 }}>
          {steps.length ? `Do this next (${steps.length})` : "You're all caught up"}
        </h2>
        {steps.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing needs you right now. We&apos;ll email you when there&apos;s a new bid, contract or payment.</p>
        ) : (
          <ol className="todo-list">
            {steps.map((s, n) => (
              <li key={s.key} className={`todo ${s.tone}`}>
                <span className="todo-n" aria-hidden="true">{n + 1}</span>
                <div className="todo-body">
                  <strong>{s.title}</strong>
                  <div className="small">{s.detail}</div>
                </div>
                <Link className={`btn${s.tone === "info" ? "" : " primary"}`} href={s.href}>{s.cta}</Link>
              </li>
            ))}
          </ol>
        )}
      </section>

      {!p.paper.blocked && (
        <p className="paper-ok small">
          <span aria-hidden="true">✓</span> Paperwork all set, so you can send invoices. <Link href="/sub/paperwork">See or update it</Link>
        </p>
      )}

      {canBill && (
        <section className="card row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2 style={{ margin: 0 }}>Ready to bill?</h2>
            <div className="small muted">
              {money(p.billable.reduce((n, b) => n + b.left, 0))} left to bill on {p.billable.length} contract{p.billable.length === 1 ? "" : "s"}.
            </div>
          </div>
          <Link className="btn primary" href="/sub/money#invoice">Send an invoice</Link>
        </section>
      )}

      {(soon.length > 0 || p.todos.length > 0) && (
        <section className="card stack">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>On site, next 2 weeks</h2>
            <Link className="btn small" href="/sub/schedule">Whole job schedule</Link>
          </div>
          {soon.length > 0 && (
            <ul className="plain-list">
              {soon.map((t) => {
                const now = t.start_date! <= today;
                return (
                  <li key={t.id}>
                    <div>
                      <strong>{t.name}</strong>
                      {now && <span className="badge active" style={{ marginLeft: 6 }}>Now</span>}
                      <div className="small muted">{p.jobName.get(t.project_id)}</div>
                    </div>
                    <div className="small nowrap">{now ? `Until ${date(t.end_date)}` : `Starts ${date(t.start_date)}`}</div>
                  </li>
                );
              })}
            </ul>
          )}
          {p.todos.length > 0 && (
            <>
              <h3 style={{ margin: 0 }}>{p.todos.some((t) => t.kind === "warranty") ? "Punch list, repairs and to-dos" : "Punch list and to-dos"} ({p.todos.length})</h3>
              <ul className="plain-list">
                {p.todos.map((t) => (
                  <li key={t.id}>
                    <div>
                      <strong>{t.title}</strong>{t.kind === "warranty" && <span className="badge open" style={{ marginLeft: 6 }}>Warranty repair</span>}
                      {t.owner_note ? <div className="small crit-note">Not right yet: {t.owner_note}</div> : null}
                      <div className="small muted">
                        {p.jobName.get(t.project_id)}
                        {t.location ? ` · ${t.location}` : ""}
                        {t.due_date ? <> · <span className={t.due_date < today ? "late" : undefined}>due {date(t.due_date)}</span></> : null}
                      </div>
                    </div>
                    <form action={setMyTodoDone}>
                      <input type="hidden" name="id" value={t.id} />
                      <input type="hidden" name="done" value="1" />
                      <button className="btn small primary">Done</button>
                    </form>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <Link href="/sub/money" className="stats sub-money" aria-label="Money: see all invoices and payments">
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(p.totals.contract)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(p.totals.paid)}</div></div>
        <div className="stat"><div className="label">Waiting to be paid</div><div className="value">{money(p.totals.billed - p.totals.paid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(p.totals.remaining)}</div></div>
      </Link>
    </>
  );
}
