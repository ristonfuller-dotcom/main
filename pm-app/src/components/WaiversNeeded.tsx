import { createHash } from "crypto";
import { OwedFields } from "@/components/OwedFields";
import { date, money } from "@/lib/format";
import { waiversToSign, type SubInvoice } from "@/lib/subs";
import { supplierWaiverMissing, supplierWaivers } from "@/lib/waivers";
import { createClient } from "@/lib/supabase/server";

type Action = (fd: FormData) => Promise<void>;

/**
 * Sub portal: the lien waivers we still need. A conditional one for each
 * invoice, and an unconditional one once each payment has cleared. The app
 * fills each waiver in from the invoice; the sub reads it and signs by typing
 * their name. Uploading a waiver signed on paper still works.
 */
export async function WaiversNeeded({
  invoices,
  back,
  today,
  action,
  signAction,
  supplierAction,
  titles,
}: {
  invoices: SubInvoice[];
  back: string;
  today: string;
  action: Action;
  signAction: Action;
  supplierAction: Action;
  titles: Map<string, string>;
}) {
  const supabase = await createClient();
  const need = waiversToSign(invoices, today).sort((a, b) => Number(b.due) - Number(a.due));
  const openIds = invoices.filter((i) => i.status === "submitted" || i.status === "approved").map((i) => i.id);
  const [{ data: rules }, { data: before }, supplierMap, texts] = await Promise.all([
    supabase.from("company_settings").select("supplier_waiver_min").maybeSingle(),
    supabase.from("lien_waivers").select("sub_invoice_id, listed").in("sub_invoice_id", need.map((x) => x.i.id)).order("signed_at"),
    supplierWaivers(supabase, openIds),
    Promise.all(
      need.map(async ({ i, kind }) => {
        const { data, error } = await supabase.rpc("lien_waiver_text", { p_invoice_id: i.id, p_kind: kind });
        return error ? null : (data as string);
      }),
    ),
  ]);
  // What they listed on this bill's last waiver, so it isn't lost by forgetting to type it again.
  const listed = new Map((before ?? []).map((w) => [w.sub_invoice_id as string, (w.listed as string | null) ?? ""]));
  const min = Number(rules?.supplier_waiver_min ?? 5000);
  const suppliers = [...supplierMap.values()].flat().filter((s) => supplierWaiverMissing(s, min));
  if (!need.length && !suppliers.length) return null;
  const due = need.filter((x) => x.due).length;
  return (
    <section className="card stack" id="waivers">
      <h2 style={{ margin: 0 }}>{due ? `Lien waivers to sign (${due})` : "Lien waivers"}</h2>
      {due > 0 && (
        <p className="small muted" style={{ margin: 0 }}>
          We filled these in from your invoice. Read it, then type your name to sign. Your next payment waits until they&apos;re signed.
        </p>
      )}
      {need.map(({ i, kind, due: now, lands }, n) => {
        const body = texts[n];
        const [heading, ...paras] = (body ?? "").split("\n\n");
        const net = Number(i.amount) - Number(i.retainage_held ?? 0);
        const paid = `Paid${i.paid_date ? ` ${date(i.paid_date)}` : ""}${i.paid_ref ? ` (${i.paid_ref})` : ""}.`;
        const why = !body
          ? "The office is still filling in the property details for this job. Nothing for you to do yet. We'll email you when it's ready."
          : kind === "unconditional"
            ? now
              ? `${paid} Once it has cleared your bank, sign the unconditional waiver.`
              : `${paid} Nothing to do yet. Sign after it clears your bank, which should be by ${date(lands)}.`
            : i.extra_denied_amount
              ? `The ${money(i.extra_denied_amount)} of extra work wasn't approved (${i.extra_denied_reason}), so this waiver is for the new amount. Sign it so the invoice can be paid.`
              : i.is_retainage_release
                ? "This is the retainage we held. Sign the final waiver so it can be paid."
                : "Sign the conditional waiver for this invoice so it can be paid. It only counts once you have the money.";
        return (
          <div key={`${i.id}-${kind}`} className="stack" style={{ borderTop: "1px solid var(--line, #ddd)", paddingTop: 8 }}>
            <div className="row" style={{ alignItems: "center" }}>
              <div style={{ flex: "1 1 260px" }}>
                <strong>{titles.get(i.subcontract_id) ?? "Invoice"} {i.is_retainage_release ? "retainage" : i.invoice_no ? `#${i.invoice_no}` : ""}, {money(net)}</strong>
                <div className="small muted">{why}</div>
              </div>
              <span className={`badge ${kind === "unconditional" ? "punch_list" : "sent"}`}>{kind === "unconditional" ? "Unconditional" : "Conditional"}{i.is_final ? ", final" : ""}</span>
            </div>
            {body && (
              <details className="waiver-open" open={n === 0 && now}>
                <summary className="btn">{now ? "Read and sign" : "It already cleared, sign now"}</summary>
                <div className="waiver-preview" style={{ background: "#fff", color: "#111", border: "1px solid #ccc", borderRadius: 6, padding: "0.75rem 1rem", maxHeight: "22rem", overflowY: "auto", marginBottom: "0.75rem" }}>
                  <div style={{ fontWeight: 700, textAlign: "center", marginBottom: "0.5rem" }}>{heading}</div>
                  {paras.map((p, k) => (
                    <p key={k} className="small" style={{ whiteSpace: "pre-wrap", margin: "0 0 0.6rem" }}>{p}</p>
                  ))}
                </div>
                <form action={signAction} className="stack">
                  <input type="hidden" name="invoice_id" value={i.id} />
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="back" value={back} />
                  {/* The exact words on screen. If the numbers change before they sign, they're asked to read it again. */}
                  <input type="hidden" name="seen" value={createHash("md5").update(body).digest("hex")} />
                  {i.is_final && !i.is_retainage_release && (
                    <p className="notice small" style={{ margin: 0 }}>This is the <strong>final</strong> waiver: it says your work on this contract is finished. More to bill? Call the office before you sign.</p>
                  )}
                  <OwedFields min={money(min)} />
                  <label>
                    Anything else we owe you on this contract? List it with the amount, or leave blank
                    <input name="kept" maxLength={300} defaultValue={listed.get(i.id) ?? ""} placeholder="e.g. $1,200 for the extra footing" />
                  </label>
                  <p className="small muted" style={{ margin: 0 }}>What you enter here is added to the waiver. Money you don&apos;t list, you give up{kind === "conditional" ? " when this payment clears" : ""}.</p>
                  {kind === "unconditional" && (
                    <label className="check"><input type="checkbox" name="cleared" required /> The money is in our bank and has cleared.</label>
                  )}
                  <label className="check"><input type="checkbox" name="agree" required /> I read this waiver, and I&apos;m allowed to sign it for my company.</label>
                  <div className="form-grid">
                    <label>Type your full name to sign<input name="signed_name" required autoComplete="name" /></label>
                    <label>Your title<input name="signed_title" required placeholder="e.g. Owner" autoComplete="organization-title" /></label>
                  </div>
                  <div><button className="btn primary">Sign waiver</button></div>
                </form>
              </details>
            )}
            {now && (
              <details>
                <summary className="small">Signed one on paper instead? Upload it</summary>
                <form action={action} className="row" style={{ alignItems: "center", marginTop: 6 }}>
                  <input type="hidden" name="invoice_id" value={i.id} />
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="back" value={back} />
                  <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" required aria-label="Signed waiver" />
                  <button className="btn small">Send waiver</button>
                </form>
              </details>
            )}
          </div>
        );
      })}
      {suppliers.length > 0 && (
        <div className="stack" style={{ borderTop: "1px solid var(--line, #ddd)", paddingTop: 8 }} id="suppliers">
          <strong>Waivers from your suppliers ({suppliers.length})</strong>
          <div className="small muted">Ask each one for a signed lien waiver and upload it here. The invoice can&apos;t be paid until it&apos;s in.</div>
          {suppliers.map((s) => (
            <form key={s.id} action={supplierAction} className="row" style={{ alignItems: "center" }}>
              <input type="hidden" name="id" value={s.id} />
              <input type="hidden" name="back" value={back} />
              <span style={{ flex: "1 1 200px" }}>{s.name}{Number(s.amount) > 0 ? `, ${money(s.amount)}` : ""}</span>
              <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" required aria-label={`Waiver from ${s.name}`} />
              <button className="btn small">Send waiver</button>
            </form>
          ))}
        </div>
      )}
    </section>
  );
}
