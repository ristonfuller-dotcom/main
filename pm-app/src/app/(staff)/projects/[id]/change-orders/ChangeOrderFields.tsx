import type { ChangeOrder } from "@/lib/change-orders";

type Opt = { id: string; label: string };

/** The inputs shared by the new and edit change order forms. */
export function ChangeOrderFields({ co, lines, contracts, tasks, hasClient }: { co?: ChangeOrder; lines: Opt[]; contracts: Opt[]; tasks: Opt[]; hasClient: boolean }) {
  return (
    <div className="form-grid">
      <label className="wide">Title<input name="title" required defaultValue={co?.title ?? ""} placeholder="e.g. Add covered deck at Unit B" /></label>
      <label className="wide">
        Description {hasClient ? "(the client sees this, and so does the sub if their contract changes)" : "(the sub sees this if their contract changes)"}
        <textarea name="description" defaultValue={co?.description ?? ""} />
      </label>
      <label>
        Budget line
        <select name="budget_line_id" defaultValue={co?.budget_line_id ?? ""}>
          <option value="">New line (name below)</option>
          {lines.map((l) => (
            <option key={l.id} value={l.id}>{l.label}</option>
          ))}
        </select>
      </label>
      <label>New line name<input name="new_category" defaultValue={co?.new_category ?? ""} placeholder="Uses the title if blank" /></label>
      <label>Our cost change ($)<input name="cost_change" inputMode="decimal" defaultValue={co?.cost_change ?? ""} placeholder="e.g. 4000 or -1500" /></label>
      <label>
        Client price change ($)
        <input name="price_change" inputMode="decimal" defaultValue={co?.price_change ?? ""} placeholder={hasClient ? "What the client pays" : "0 for in-house jobs"} />
      </label>
      <label>Schedule change (days)<input name="days_change" type="number" step="1" defaultValue={co?.days_change ?? ""} /></label>
      {hasClient && tasks.length > 0 && (
        <label>
          Work it changes (the client has to sign before it starts)
          <select name="before_task_id" defaultValue={co?.before_task_id ?? ""}>
            <option value="">Pick from the schedule</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
        </label>
      )}
      {!hasClient && co?.before_task_id ? <input type="hidden" name="before_task_id" value={co.before_task_id} /> : null}
      {contracts.length > 0 && (
        <>
          <label>
            Changes a sub&apos;s contract
            <select name="subcontract_id" defaultValue={co?.subcontract_id ?? ""}>
              <option value="">No</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </label>
          <label>Sub contract change ($)<input name="sub_change" inputMode="decimal" defaultValue={co?.sub_change ?? ""} /></label>
        </>
      )}
    </div>
  );
}
