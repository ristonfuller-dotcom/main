/** The property's owner and address, when the job still needs them. Goes inside the form that sends a contract. */
export function PropertyFields({ missing, required }: { missing: string[]; required?: boolean }) {
  if (!missing.length) return null;
  return (
    <fieldset className="stack our-signature property-fields">
      <legend>Who owns the property? Needed before you send the first contract</legend>
      <div className="form-grid">
        {missing.includes("property owner") && (
          <label className="wide">Property owner, exactly as on the deed<input name="property_owner" required={required} placeholder="e.g. Example Holdings LLC" /></label>
        )}
        {missing.includes("address or legal description") && (
          <>
            <label>Job address<input name="address" placeholder="e.g. 100 Example Rd, Wasilla" /></label>
            <label>Or the legal description<input name="legal_description" placeholder="e.g. Lot 4, Block 2, Example Subdivision" /></label>
          </>
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>You enter it once per job. It fills in the contract, tells every sub who to make their invoice out to, and goes on the lien waivers.</p>
    </fieldset>
  );
}
