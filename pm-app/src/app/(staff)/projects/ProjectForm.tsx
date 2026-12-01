import type { Client, Project } from "@/lib/types";
import { CONTRACT_TYPE_LABEL, PROJECT_STATUSES, PROJECT_STATUS_LABEL } from "@/lib/format";

export function ProjectFields({
  project,
  clients,
  defaultTaxRate = 0,
  allowNewClient = false,
  defaultClientId,
}: {
  project?: Project;
  clients: Pick<Client, "id" | "name">[];
  defaultTaxRate?: number;
  allowNewClient?: boolean;
  defaultClientId?: string;
}) {
  const taxPct = Number(((project?.tax_rate ?? defaultTaxRate) * 100).toFixed(3));
  return (
    <div className="form-grid">
      <label className="wide">
        Project name
        <input name="name" required defaultValue={project?.name} placeholder="Smith bathroom remodel" />
      </label>
      <label>
        Client
        <select name="client_id" defaultValue={project?.client_id ?? defaultClientId ?? ""}>
          <option value="">No client yet</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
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
      {allowNewClient ? (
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
      <label>
        Start date
        <input name="start_date" type="date" defaultValue={project?.start_date ?? ""} />
      </label>
      <label>
        Target finish
        <input name="target_date" type="date" defaultValue={project?.target_date ?? ""} />
      </label>
      <label className="wide">
        Notes
        <textarea name="notes" defaultValue={project?.notes ?? ""} />
      </label>
    </div>
  );
}
