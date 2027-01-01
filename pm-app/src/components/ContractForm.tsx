import type { Signer } from "@/lib/signature";
import { OurSignature } from "./OurSignature";
import { PropertyFields } from "./PropertyFields";
import { createContract, saveContract } from "@/app/(staff)/projects/contract-actions";

type Option = { id: string; name: string };

/**
 * The subcontract builder: Riston types the work, price, scope and dates.
 * The sub's name, contact, the job and the company fill in on their own.
 */
export function ContractForm({
  projectId,
  contractId,
  subs,
  lines,
  defaults,
  sent,
  signer,
  company,
  propertyMissing = [],
}: {
  projectId: string;
  /** Set when changing a contract that already exists. */
  contractId?: string;
  /** Only for a new contract: who it's with, and the budget line. */
  subs?: Option[];
  lines?: Option[];
  defaults: {
    sub_id?: string | null;
    title?: string | null;
    amount?: number | null;
    scope_of_work?: string | null;
    start_date?: string | null;
    finish_date?: string | null;
    special_terms?: string | null;
    terms?: string | null;
  };
  /** Already in the sub's portal. */
  sent?: boolean;
  /** Who signs for the company, and the company's name. */
  signer: Signer;
  company: string;
  /** What the job still needs before a contract can go out. */
  propertyMissing?: string[];
}) {
  const isNew = !contractId;
  return (
    <form action={isNew ? createContract : saveContract} className="card stack no-print">
      <input type="hidden" name="project_id" value={projectId} />
      {contractId && <input type="hidden" name="contract_id" value={contractId} />}
      <div className="form-grid">
        {isNew && (
          <label>
            Sub
            <select name="sub_id" required defaultValue={defaults.sub_id ?? ""}>
              <option value="" disabled>Pick a sub…</option>
              {(subs ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label>
          Work
          <input name="title" required defaultValue={defaults.title ?? ""} placeholder="e.g. Framing" />
        </label>
        <label>
          Contract amount
          <input name="amount" inputMode="decimal" required defaultValue={defaults.amount ?? ""} placeholder="$" />
        </label>
        {isNew && (
          <label>
            Budget line
            <select name="budget_line_id" defaultValue="">
              <option value="">No budget line</option>
              {(lines ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
        )}
        <label>
          Start date
          <input name="start_date" type="date" defaultValue={defaults.start_date ?? ""} />
        </label>
        <label>
          Finish date
          <input name="finish_date" type="date" defaultValue={defaults.finish_date ?? ""} />
        </label>
        <label className="check wide">
          <input type="checkbox" name="add_to_schedule" defaultChecked /> Put these dates on the job schedule (the sub sees it live in their portal)
        </label>
        <label className="wide">
          Scope of work
          <textarea
            name="scope_of_work"
            rows={8}
            defaultValue={defaults.scope_of_work ?? ""}
            placeholder={"What they do, one item per line. For example:\nFrame all walls, floors and roof per plans\nInstall windows and exterior doors\nBlocking for cabinets and grab bars\nHaul off framing scrap"}
          />
        </label>
        <label className="wide">
          Special conditions for this job (optional)
          <textarea
            name="special_terms"
            rows={3}
            defaultValue={defaults.special_terms ?? ""}
            placeholder="e.g. Work hours 7am to 7pm. Park on the street. Crane day is the 14th."
          />
        </label>
      </div>
      <details>
        <summary className="small">Standard terms {isNew ? "(from Settings)" : "on this contract"}: change them for this contract only</summary>
        <textarea name="terms" rows={10} defaultValue={defaults.terms ?? ""} style={{ width: "100%", marginTop: 6 }} placeholder="Leave blank to use the terms in Settings." />
      </details>
      <p className="small muted" style={{ margin: 0 }}>
        The sub&apos;s company, contact, phone and email, the job name and address, and your company fill in on their own.
      </p>
      <PropertyFields missing={propertyMissing} />
      <OurSignature signer={signer} company={company} />
      <div className="row">
        {sent ? (
          <button className="btn primary">Save, sign and tell the sub</button>
        ) : (
          <>
            <button className="btn">Save draft</button>
            <button className="btn primary" name="send" value="1">Sign and send to sub</button>
          </>
        )}
      </div>
    </form>
  );
}
