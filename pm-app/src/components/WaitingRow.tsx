"use client";

// A "Waiting on" item as one line of the to-do list: something an agency, bank
// or engineer needs, with the person who has it. Hand-off, history and editing
// are on the item's own page.
import Link from "next/link";
import { useState, useTransition } from "react";
import { setWaitingItemDone } from "@/app/(staff)/list/actions";
import { waitTag, type EmailState } from "@/lib/email-track";

export type WaitingRowProps = { id: string; title: string; owner: string | null; waitingFor: string | null; due: string; late: boolean; done?: boolean; job?: string; emailState?: EmailState | null; emailLink?: string | null };

export function WaitingRow(p: WaitingRowProps) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toggle = () => {
    if (pending) return;
    setError(null);
    start(async () => {
      try {
        setError((await setWaitingItemDone(p.id, !p.done)).error ?? null);
      } catch {
        setError("Didn't save. Check your connection and try again.");
      }
    });
  };
  return (
    <li className={`task-row${p.done ? " done" : ""}`}>
      <div className="todo-line">
        <button type="button" className={`tick${p.done ? " on" : ""}`} disabled={pending} title={p.done ? "Mark not done" : "Done"} aria-label={`${p.done ? "Mark not done" : "Done"}: ${p.title}`} onClick={toggle}>✓</button>
        <div className="grow">
          <div className="todo-title"><Link href={`/waiting/${p.id}`}>{p.title}</Link></div>
          <div className="small muted">
            <span className="wait-tag">{waitTag(p.emailState)}</span>
            {p.waitingFor ? `${p.waitingFor} · ` : ""}
            <span className={p.owner ? undefined : "late"}>{p.owner ? `${p.owner} ${p.owner === "You" ? "have" : "has"} it` : "Nobody has it yet"}</span>
            {p.job ? ` · ${p.job}` : ""}
          </div>
        </div>
        {!p.done && <span className={`small nowrap todo-when${p.late ? " late" : ""}`}>{p.due}</span>}
        <div className="todo-buttons">
          {p.emailState && p.emailLink && <a href={p.emailLink} target="_blank" rel="noreferrer noopener" className="btn small" title="Open the email" aria-label={`Open the email: ${p.title}`}>↗</a>}
          <Link href={`/waiting/${p.id}`} className="btn small">{p.done ? "Open" : "Hand off"}</Link>
        </div>
      </div>
      <div role="status" className="small todo-error">{error}</div>
    </li>
  );
}
