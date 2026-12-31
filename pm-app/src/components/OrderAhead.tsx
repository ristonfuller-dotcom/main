"use client";

// "Order ahead" on a job's Schedule page: things that take weeks to arrive, and
// the day each has to be ordered. Saves in place; the page never jumps.
import { useState, useTransition } from "react";
import { removeOrder, saveOrder, setOrdered, type OrderInput } from "@/app/(staff)/projects/order-actions";
import { date } from "@/lib/format";
import { arrives, landsLate, orderState } from "@/lib/order-ahead";

/** `orderedOn` is the Alaska day it was marked ordered, or null while it's open. */
export type Order = { id: string; item: string; weeks: number; taskId: string | null; subId: string | null; orderBy: string | null; orderedOn: string | null };
type Task = { id: string; name: string; start_date: string | null; done: boolean };
type Sub = { id: string; name: string };
type Shared = { projectId: string; tasks: Task[]; subs: Sub[]; today: string };

function useSave() {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (save: () => Promise<{ error?: string }>, after?: () => void) => {
    if (pending) return;
    setError(null);
    start(async () => {
      try {
        const r = await save();
        if (r.error) setError(r.error);
        else after?.();
      } catch {
        setError("Didn't save. Check your connection and try again.");
      }
    });
  };
  return { error, pending, run };
}

const Problem = ({ text }: { text: string | null }) => <div role="status" className="small todo-error">{text}</div>;
const BLANK: OrderInput = { item: "", weeks: "", taskId: "", subId: "" };

function OrderForm({ projectId, tasks, subs, order, close }: Shared & { order?: Order; close?: () => void }) {
  const [v, setV] = useState<OrderInput>(order ? { item: order.item, weeks: String(order.weeks), taskId: order.taskId ?? "", subId: order.subId ?? "" } : BLANK);
  const [sure, setSure] = useState(false);
  const { error, pending, run } = useSave();
  const set = (k: keyof OrderInput) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));
  const task = tasks.find((t) => t.id === v.taskId);
  const weeks = Number(v.weeks);
  const by = task?.start_date && Number.isInteger(weeks) && weeks > 0 && weeks <= 104 ? arrives(task.start_date, -weeks) : null;
  return (
    <form className={order ? "todo-edit stack" : "stack"} onSubmit={(e) => { e.preventDefault(); run(() => saveOrder(projectId, order?.id ?? null, v), () => (order ? close?.() : setV(BLANK))); }}>
      <div className="todo-fields">
        <label>Item<input value={v.item} onChange={set("item")} required maxLength={200} placeholder="e.g. Windows" /></label>
        <label>Weeks to arrive<input type="number" inputMode="numeric" min="1" max="104" value={v.weeks} onChange={set("weeks")} required placeholder="10" /></label>
        <label>Needed for
          <select value={v.taskId} onChange={set("taskId")} required>
            <option value="">Pick a task</option>
            {tasks.filter((t) => !t.done || t.id === v.taskId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>Who orders it
          <select value={v.subId} onChange={set("subId")}>
            <option value="">Us</option>
            {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </div>
      <div className="row">
        <button className={`btn primary${order ? " small" : ""}`} disabled={pending}>{pending ? "Saving" : order ? "Save" : "Add"}</button>
        {order && <button type="button" className="btn small" onClick={close}>Cancel</button>}
        {by && <span className="small">Order by <strong>{date(by)}</strong></span>}
        {task && !task.start_date && <span className="small muted">Gets a date when {task.name} does.</span>}
        {order && (
          <>
            <span className="spacer" />
            {sure ? (
              <>
                <span className="small">Delete it for good?</span>
                <button type="button" className="btn small danger" disabled={pending} onClick={() => run(() => removeOrder(projectId, order.id))}>Yes, delete</button>
                <button type="button" className="btn small" onClick={() => setSure(false)}>Keep</button>
              </>
            ) : <button type="button" className="btn small danger" onClick={() => setSure(true)}>Delete</button>}
          </>
        )}
      </div>
      <Problem text={error} />
    </form>
  );
}

function OrderRow({ order: o, ...shared }: Shared & { order: Order }) {
  const { projectId, tasks, subs, today } = shared;
  const [editing, setEditing] = useState(false);
  const { error, pending, run } = useSave();
  const task = tasks.find((t) => t.id === o.taskId);
  const sub = subs.find((s) => s.id === o.subId);
  const state = orderState(o.orderBy, today);
  const late = task ? landsLate(o.orderedOn ?? today, o.weeks, task.start_date, task.name) : null;
  return (
    <li className="task-row">
      <div className="todo-line">
        <div className="grow">
          <div><strong>{o.item}</strong></div>
          <div className="small muted">
            {task ? <>For {task.name}{task.start_date ? `, starts ${date(task.start_date)}` : ", not scheduled yet"}</> : <span className="late">Its task was deleted. Edit it and pick another.</span>}
            {` · ${o.weeks} week${o.weeks === 1 ? "" : "s"} to arrive · ${sub ? `${sub.name} orders it` : "We order it"}`}
          </div>
          {!o.orderedOn && late && <div className="small late">Ordered today, it lands {date(arrives(today, o.weeks))}, {late}.</div>}
          {o.orderedOn && <div className="small">Ordered {date(o.orderedOn)}, should land about {date(arrives(o.orderedOn, o.weeks))}{late && <span className="late">, {late}</span>}</div>}
        </div>
        {!o.orderedOn && (
          <div className={`order-by${state.late ? " late" : ""}`}>
            {o.orderBy ? <strong>Order by {date(o.orderBy)}</strong> : null}
            <span className="small">{state.text}</span>
          </div>
        )}
        <div className="todo-buttons">
          <button type="button" className={`btn small${o.orderedOn ? "" : " primary"}`} disabled={pending} aria-label={`${o.orderedOn ? "Undo" : "Mark ordered"}: ${o.item}`} onClick={() => run(() => setOrdered(projectId, o.id, !o.orderedOn))}>{o.orderedOn ? "Undo" : "Mark ordered"}</button>
          <button type="button" className="btn small" aria-expanded={editing} aria-label={`Edit ${o.item}`} onClick={() => setEditing((e) => !e)}>Edit</button>
        </div>
      </div>
      <Problem text={error} />
      {editing && <OrderForm {...shared} order={o} close={() => setEditing(false)} />}
    </li>
  );
}

export function OrderAhead({ orders, ...shared }: Shared & { orders: Order[] }) {
  const open = orders.filter((o) => !o.orderedOn).sort((a, b) => (a.orderBy ?? "9999").localeCompare(b.orderBy ?? "9999"));
  const ordered = orders.filter((o) => o.orderedOn);
  return (
    <section className="card stack no-print" id="order-ahead">
      <div>
        <h2 style={{ margin: 0 }}>Order ahead {open.length > 0 && <span className="small muted">{open.length}</span>}</h2>
        <p className="small muted" style={{ margin: "0.25rem 0 0" }}>Things that take weeks to arrive. The order-by date moves with the schedule and shows on your to-do list.</p>
      </div>
      {open.length > 0 && <ul className="todos">{open.map((o) => <OrderRow key={o.id} order={o} {...shared} />)}</ul>}
      <OrderForm {...shared} />
      {ordered.length > 0 && (
        <details>
          <summary className="small">Ordered ({ordered.length})</summary>
          <ul className="todos">{ordered.map((o) => <OrderRow key={o.id} order={o} {...shared} />)}</ul>
        </details>
      )}
    </section>
  );
}
