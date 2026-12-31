"use client";

import { useState, useTransition } from "react";
import { confirmForSub } from "@/app/(staff)/projects/field-actions";
import type { AnswerState } from "@/lib/task-answers";

/**
 * Under the sub's name in a schedule row: did they say yes to these dates? If
 * they told the office by phone instead, one tap marks it, and the screen stays put.
 */
export function SubDates({ projectId, id, start, end, state, note, byOffice, login }: {
  projectId: string; id: string; start: string; end: string; state: AnswerState; note: string | null; byOffice: boolean; login: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  if (state === "yes") return <div className="small date-yes">✓ Confirmed{byOffice ? " (marked by the office)" : ""}</div>;
  const mark = () => {
    if (pending) return;
    setError(null);
    startSave(async () => {
      try {
        setError((await confirmForSub(projectId, id, start, end)).error ?? null);
      } catch {
        setError("Didn't save. Check your connection and try again.");
      }
    });
  };
  return (
    <div className="small">
      {state === "no" && <div className="date-no">Can&apos;t make it{note ? `: "${note}"` : ""}</div>}
      {state === "moved" && <div className="muted">Dates moved, not confirmed again</div>}
      {state === "none" && <div className="muted">{login ? "Not confirmed yet" : "Not confirmed (no portal login yet)"}</div>}
      <button type="button" className="linkish no-print" onClick={mark} aria-disabled={pending}>{pending ? "Saving" : "They told me yes"}</button>
      {error && <div role="alert" style={{ color: "var(--bad)" }}>{error}</div>}
    </div>
  );
}
