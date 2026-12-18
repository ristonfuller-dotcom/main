"use client";

import { useState, useTransition } from "react";
import { setTaskDates } from "@/app/(staff)/projects/field-actions";

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * Start and end date boxes right in a schedule row. Moving the start moves the
 * end with it (same number of days); then change the end if the length changed.
 * A Save button shows once something changed. The database moves the tasks
 * waiting on this one and logs the change in schedule history.
 */
export function TaskDates({ projectId, id, start, end }: { projectId: string; id: string; start: string; end: string }) {
  const [s, setS] = useState(start);
  const [e, setE] = useState(end);
  const [msg, setMsg] = useState<{ error?: string } | null>(null);
  const [pending, startSave] = useTransition();
  const changed = s !== start || e !== end;

  const save = () => {
    if (!changed || pending) return;
    startSave(async () => {
      const res = await setTaskDates(projectId, id, s, e);
      // On success the page reloads its data and this row (and any task waiting
      // on it) shows the new dates.
      setMsg(res.error ? { error: res.error } : null);
    });
  };

  return (
    <div className="stack" style={{ gap: 4 }}>
      <input
        type="date"
        value={s}
        aria-label="Start"
        title="Start"
        onChange={(ev) => {
          const v = ev.target.value;
          setMsg(null);
          if (isDate(v) && isDate(s) && isDate(e)) setE(addDays(e, daysBetween(s, v)));
          setS(v);
        }}
        onKeyDown={(ev) => ev.key === "Enter" && save()}
      />
      <input
        type="date"
        value={e}
        min={isDate(s) ? s : undefined}
        aria-label="End"
        title="End"
        onChange={(ev) => { setMsg(null); setE(ev.target.value); }}
        onKeyDown={(ev) => ev.key === "Enter" && save()}
      />
      {changed && (
        <div className="row" style={{ gap: 4 }}>
          <button type="button" className="btn small primary" onClick={save} disabled={pending}>{pending ? "Saving" : "Save"}</button>
          <button type="button" className="btn small" onClick={() => { setS(start); setE(end); setMsg(null); }} disabled={pending}>Undo</button>
        </div>
      )}
      {msg?.error && <div className="small" style={{ color: "var(--bad)" }}>{msg.error}</div>}
    </div>
  );
}
