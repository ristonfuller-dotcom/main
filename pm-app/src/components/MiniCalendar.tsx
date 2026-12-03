"use client";

import { useState } from "react";

import type { CalendarMark } from "@/lib/calendar-marks";

const pad = (n: number) => String(n).padStart(2, "0");
const key = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** A small month calendar for reference: today circled, arrows to change month, a gold dot on days a task starts or finishes. */
export function MiniCalendar({ today, marks = [] }: { today: string; marks?: CalendarMark[] }) {
  const [ty, tm] = today.split("-").map(Number);
  const [view, setView] = useState({ y: ty, m: tm - 1 });
  const byDay = new Map<string, string[]>();
  for (const x of marks) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x.label]);

  const first = new Date(view.y, view.m, 1);
  const lead = first.getDay();
  const cells: { y: number; m: number; d: number; out: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(view.y, view.m, 1 - lead + i);
    cells.push({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), out: d.getMonth() !== view.m });
  }
  const move = (n: number) => setView((v) => { const d = new Date(v.y, v.m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const todayLong = new Date(ty, tm - 1, Number(today.slice(8))).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const title = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const onToday = view.y === ty && view.m === tm - 1;

  return (
    <div className="mini-cal">
      <div className="mini-cal-today">{todayLong}</div>
      <div className="mini-cal-head">
        <strong>{title}</strong>
        <div className="mini-cal-nav">
          {!onToday && <button type="button" className="mini-cal-btn text" onClick={() => setView({ y: ty, m: tm - 1 })}>Today</button>}
          <button type="button" className="mini-cal-btn" onClick={() => move(-1)} aria-label="Previous month">‹</button>
          <button type="button" className="mini-cal-btn" onClick={() => move(1)} aria-label="Next month">›</button>
        </div>
      </div>
      <div className="mini-cal-grid">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => <span key={d} className="mini-cal-dow">{d}</span>)}
        {cells.map((c) => {
          const k = key(c.y, c.m, c.d);
          const notes = byDay.get(k);
          return (
            <span
              key={k}
              className={`mini-cal-day${c.out ? " out" : ""}${k === today ? " is-today" : ""}`}
              title={notes ? notes.join("\n") : undefined}
            >
              {c.d}
              {notes ? <i className="mini-cal-dot" /> : null}
            </span>
          );
        })}
      </div>
      {marks.length > 0 && <div className="mini-cal-key small muted"><i className="mini-cal-dot inline" /> a task starts or finishes (point at the day to see which)</div>}
    </div>
  );
}

