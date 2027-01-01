import { OwedFields } from "./OwedFields";

/** The waiver's wording, filled in, to read before signing. */
export function WaiverWords({ body }: { body: string }) {
  const [heading, ...paras] = body.split("\n\n");
  return (
    <div className="waiver-preview" tabIndex={0} role="region" aria-label="Lien waiver to read" style={{ background: "#fff", color: "#111", border: "1px solid #ccc", borderRadius: 6, padding: "0.75rem 1rem", maxHeight: "22rem", overflowY: "auto", marginBottom: "0.75rem" }}>
      <div style={{ fontWeight: 700, textAlign: "center", marginBottom: "0.5rem" }}>{heading}</div>
      {paras.map((p, k) => (
        <p key={k} className="small" style={{ whiteSpace: "pre-wrap", margin: "0 0 0.6rem" }}>{p}</p>
      ))}
    </div>
  );
}

/** What the sub answers to sign a waiver. Goes inside a form, under the wording. */
export function WaiverSignFields({ kind, final, min, kept, signer }: {
  kind: "conditional" | "unconditional";
  /** The last waiver on the contract, not a retainage release. */
  final: boolean;
  /** Suppliers owed this much or more get listed, as money. */
  min: string;
  kept?: string;
  /** Who signed last time, so nobody types it twice. */
  signer: { name: string; title: string };
}) {
  return (
    <>
      {final && (
        <p className="notice small" style={{ margin: 0 }}>This is the <strong>final</strong> waiver: it says your work on this contract is finished. More to bill? Call the office before you sign.</p>
      )}
      <OwedFields min={min} />
      <label>
        Anything else we owe you on this contract? List it with the amount, or leave blank
        <input name="kept" maxLength={300} defaultValue={kept ?? ""} placeholder="e.g. $1,200 for the extra footing" />
      </label>
      <p className="small muted" style={{ margin: 0 }}>What you enter here is added to the waiver. Money you don&apos;t list, you give up{kind === "conditional" ? " when this payment clears" : ""}.</p>
      {kind === "unconditional" && (
        <label className="check"><input type="checkbox" name="cleared" required /> The money is in our bank and has cleared.</label>
      )}
      <label className="check"><input type="checkbox" name="agree" required /> I read this waiver, and I&apos;m allowed to sign it for my company.</label>
      <div className="form-grid">
        <label>Your full name (this is your signature)<input name="signed_name" required autoComplete="name" defaultValue={signer.name} /></label>
        <label>Your title<input name="signed_title" required placeholder="e.g. Owner" autoComplete="organization-title" defaultValue={signer.title} /></label>
      </div>
    </>
  );
}
