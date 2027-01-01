import type { Client, Project } from "@/lib/types";
import { BUILDING_TYPES } from "@/lib/cost-history";
import { CONTRACT_TYPE_LABEL, PROJECT_STATUSES, PROJECT_STATUS_LABEL } from "@/lib/format";

export function ProjectFields({
  project,
  clients,
  defaultTaxRate = 0,
  allowNewClient = false,
  defaultClientId,
  showClient = true,
}: {
  project?: Project;
  clients: Pick<Client, "id" | "name">[];
  defaultTaxRate?: number;
  allowNewClient?: boolean;
  defaultClientId?: string;
  /** Off when client features are hidden: the client, contract type and tax boxes become hidden fields. */
  showClient?: boolean;
}) {
  const taxPct = Number(((project?.tax_rate ?? defaultTaxRate) * 100).toFixed(3));
  return (
    <div className="form-grid">
      <label className="wide">
        Job name
        <input name="name" required defaultValue={project?.name} placeholder="Smith bathroom remodel" />
      </label>
      {showClient ? (
      <label>
        Client
        <select name="client_id" defaultValue={project?.client_id ?? defaultClientId ?? ""}>
          <option value="">No client (in-house job)</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      ) : (
        <input type="hidden" name="client_id" value={project?.client_id ?? defaultClientId ?? ""} />
      )}
      <label>
        Status
        <select name="status" defaultValue={project?.status ?? "lead"}>
          {PROJECT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {PROJECT_STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      {allowNewClient && showClient ? (
        <details className="wide">
          <summary>Or add a new client</summary>
          <div className="form-grid" style={{ marginTop: "0.5rem" }}>
            <label>
              Client name
              <input name="new_client_name" placeholder="Jane Smith" />
            </label>
            <label>
              Client email (lets them log in)
              <input name="new_client_email" type="email" />
            </label>
            <label>
              Client phone
              <input name="new_client_phone" type="tel" />
            </label>
          </div>
        </details>
      ) : null}
      <label className="wide">
        Job address
        <input name="address" defaultValue={project?.address ?? ""} />
      </label>
      <label className="wide">
        Property owner (the exact name on the deed; lien waivers need it)
        <input name="property_owner" defaultValue={project?.property_owner ?? ""} placeholder="e.g. Harbor View LLC" />
      </label>
      <label>
        Company that signs and pays on this job (blank = the one in Settings)
        <input name="signing_company" defaultValue={project?.signing_company ?? ""} placeholder="Exact legal name" />
      </label>
      <label>
        That company&apos;s Alaska contractor registration number
        <input name="signing_company_license" defaultValue={project?.signing_company_license ?? ""} />
      </label>
      <label className="wide">
        Legal description (for lien waivers, if there&apos;s no street address)
        <input name="legal_description" defaultValue={project?.legal_description ?? ""} placeholder="e.g. Lot 4, Block 2, Example Subdivision" />
      </label>
      {showClient ? (
      <>
      <label>
        Contract type
        <select name="contract_type" defaultValue={project?.contract_type ?? "fixed_price"}>
          {Object.entries(CONTRACT_TYPE_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label>
        Sales tax %
        <input name="tax_rate_pct" type="number" step="0.001" min="0" max="99" defaultValue={taxPct} />
      </label>
      </>
      ) : (
        <>
          <input type="hidden" name="contract_type" value={project?.contract_type ?? "fixed_price"} />
          <input type="hidden" name="tax_rate_pct" value={taxPct} />
        </>
      )}
      <label>
        Start date
        <input name="start_date" type="date" defaultValue={project?.start_date ?? ""} />
      </label>
      <label>
        Target finish
        <input name="target_date" type="date" defaultValue={project?.target_date ?? ""} />
      </label>
      <label>
        Square feet (heated)
        <input name="square_feet" type="number" step="1" min="0" defaultValue={project?.square_feet ?? ""} />
      </label>
      <label>
        Units
        <input name="units" type="number" step="1" min="0" defaultValue={project?.units ?? ""} />
      </label>
      <label>
        Building type
        <input name="project_type" list="project-types" defaultValue={project?.project_type ?? ""} placeholder="Pick or type your own" />
        <datalist id="project-types">
          {BUILDING_TYPES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </label>
      <label>
        Lender (for draws)
        <input name="lender" defaultValue={project?.lender ?? ""} placeholder="Northrim Bank" />
      </label>
      <label className="check" style={{ alignSelf: "end" }}>
        <input type="checkbox" name="use_for_pricing" defaultChecked={project?.use_for_pricing ?? false} /> Claude can use this job&apos;s $/sf when you ask for prices
      </label>
      <label>
        Claude goes by
        <select name="pricing_basis" defaultValue={project?.pricing_basis ?? "actual"}>
          <option value="actual">Actual costs (finished job)</option>
          <option value="budget">Budget (job still running)</option>
        </select>
      </label>
      <label className="wide">
        Notes
        <textarea name="notes" defaultValue={project?.notes ?? ""} />
      </label>
    </div>
  );
}
