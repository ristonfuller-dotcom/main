"use client";

import { useState, useTransition } from "react";
import { setTaskPercent } from "@/app/(staff)/projects/field-actions";

const PCTS = [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100];

/**
 * The % done box and its Set button in a schedule row. Saves without leaving
 * the page, so the screen stays on the task (like the dates next to it).
 */
export function TaskPercent({ projectId, id, name, percent }: { projectId: string; id: string; name: string; percent: number }) {
  const [value, setValue] = useState(percent);
  const [shown, setShown] = useState(percent);
  const [msg, setMsg] = useState<{ error?: string } | null>(null);
  const [pending, startSave] = useTransition();
  // The saved number changed (this Set, or an edit elsewhere): show it.
  if (shown !== percent) {
    setShown(percent);
    setValue(percent);
  }

  const save = () => {
    if (pending) return;
    setMsg(null);
    startSave(async () => {
      try {
        setMsg(await setTaskPercent(projectId, id, value));
      } catch {
        setMsg({ error: "Didn't save. Check your connection and press Set again." });
      }
    });
  };

  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row">
        <select value={value} disabled={pending} aria-label={`Percent done: ${name}`} onChange={(ev) => { setMsg(null); setValue(Number(ev.target.value)); }}>
          {[...new Set([...PCTS, percent])].sort((a, b) => a - b).map((p) => (
            <option key={p} value={p}>{p === 0 ? "Not started" : p === 100 ? "Done (100%)" : `${p}%`}</option>
          ))}
        </select>
        <button type="button" className="btn small" onClick={save} aria-disabled={pending}>{pending ? "Saving" : "Set"}</button>
      </div>
      <div className="small" role="status" style={msg?.error ? { color: "var(--bad)" } : undefined}>{msg ? msg.error ?? "Saved" : null}</div>
    </div>
  );
}
