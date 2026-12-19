import { achLabelForSub, type SubPaySetup } from "@/lib/ach";
import { bankAdded, setPayMethod } from "@/app/sub/actions";

type Me = SubPaySetup & { pay_email: string | null; email: string | null };

/**
 * Sub portal: how I get paid. Direct deposit goes through QuickBooks Bill Pay,
 * so bank numbers are typed into Intuit's own secure form, never into this app.
 */
export function PayMethodCard({ me }: { me: Me }) {
  const ach = me.pay_method === "ach";
  const email = me.pay_email ?? me.email ?? "";
  return (
    <section className="card stack" id="pay">
      <h2 style={{ margin: 0 }}>How I get paid</h2>
      <p className={`small ${ach && me.ach_status === "ready" ? "success" : ""}`} style={{ margin: 0 }}>{achLabelForSub(me)}</p>
      {ach && me.ach_status === "invited" && (
        <form action={bankAdded}>
          <button className="btn primary">I added my bank</button>
        </form>
      )}
      <form action={setPayMethod} className="stack">
        <div className="stack" role="radiogroup" aria-label="How I get paid">
          <label className="check">
            <input type="radio" name="pay_method" value="ach" defaultChecked={ach || !me.pay_method} />{" "}
            <span>
              <strong>Direct deposit (ACH)</strong>: free, lands in your bank 3 to 5 business days after we pay. No checks to deposit.
            </span>
          </label>
          <label className="check">
            <input type="radio" name="pay_method" value="check" defaultChecked={me.pay_method === "check"} /> <span><strong>Paper check</strong></span>
          </label>
        </div>
        <label>
          Email for the secure bank form
          <input name="pay_email" type="email" defaultValue={email} placeholder="you@yourcompany.com" />
        </label>
        <p className="small muted" style={{ margin: 0 }}>
          We pay through QuickBooks. For direct deposit, QuickBooks (Intuit) emails you a secure form where you add your bank account yourself. We never see or
          store your account number, and nobody here will ever ask you for it by email or phone.
        </p>
        <div><button className="btn">{me.pay_method ? "Save" : "Save my choice"}</button></div>
      </form>
    </section>
  );
}
