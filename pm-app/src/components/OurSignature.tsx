import type { Signer } from "@/lib/signature";

/** Name and title of the person signing for the company. Goes inside a form that sends a contract. */
export function OurSignature({ signer, company }: { signer: Signer; company: string }) {
  return (
    <fieldset className="stack our-signature">
      <legend>Sign for {company}</legend>
      <div className="form-grid">
        <label>Your full name<input name="company_signed_name" defaultValue={signer.name} autoComplete="name" /></label>
        <label>Your title<input name="company_signed_title" defaultValue={signer.title} placeholder="e.g. Manager" /></label>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Sending it is your signature. If you change the contract later, you sign the new version.</p>
    </fieldset>
  );
}
