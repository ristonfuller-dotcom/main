"use client";

// One item on the full to-do list, with its subtasks, and the add box above the
// list. Everything saves in place: the page never jumps back to the top.
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { addItems, putUnder, removeItem, saveItem, setItemDone, type ItemChange } from "@/app/(staff)/list/actions";
import { date } from "@/lib/format";
import type { TodoRow } from "@/lib/todo-list";

type Job = { id: string; name: string };
/** An open item others can go under. */
export type MainPick = { id: string; title: string; project_id: string | null; hasKids: boolean };

/** Runs a save, keeps its error message next to the item. */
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

function MainSelect({ value, onChange, mains, projectId, exclude }: { value: string; onChange: (v: string) => void; mains: MainPick[]; projectId?: string | null; exclude?: string }) {
  const rest = mains.filter((m) => m.id !== exclude);
  const real = rest.filter((m) => m.hasKids || m.id === value);
  const sameJob = rest.filter((m) => !real.includes(m) && (projectId === undefined || m.project_id === projectId));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">None, it stands on its own</option>
      {real.length > 0 && <optgroup label="Main tasks">{real.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</optgroup>}
      {sameJob.length > 0 && <optgroup label="Other items">{sameJob.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</optgroup>}
    </select>
  );
}

/** The add box at the top of the page. */
export function AddTodos({ jobs, mains, subs, job }: { jobs: Job[]; mains: MainPick[]; subs: Job[]; job: string }) {
  const [text, setText] = useState("");
  const [projectId, setProjectId] = useState(job);
  const [parentId, setParentId] = useState("");
  const [day, setDay] = useState("");
  const [subId, setSubId] = useState("");
  const { error, pending, run } = useSave();
  const under = mains.find((m) => m.id === parentId);
  // A subtask is always ours, so the sub only counts on an item of its own.
  const sub = under ? "" : subId;
  return (
    <form className="card stack quick-add" onSubmit={(e) => { e.preventDefault(); run(() => addItems({ text, projectId, parentId: under?.id, day, subId: sub }), () => setText("")); }}>
      <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Add to the list, one per line\nCall the inspector about framing"} aria-label="New items" />
      <div className="todo-fields">
        <label>Job
          <select value={under ? under.project_id ?? "" : projectId} disabled={!!under} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">General (no job)</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </label>
        <label>Under main task<MainSelect value={under?.id ?? ""} onChange={setParentId} mains={mains} /></label>
        <label>Who
          <select value={sub} disabled={!!under} onChange={(e) => setSubId(e.target.value)}>
            <option value="">Us</option>
            {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>{sub ? "Due" : "Do it on"}<input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
        <button className="btn primary" disabled={pending}>{pending ? "Adding" : "Add"}</button>
      </div>
      {sub && <p className="small muted" style={{ margin: 0 }}>They see it in their portal and can mark it done.</p>}
      <Problem text={error} />
    </form>
  );
}

function EditItem({ item, jobs, mains, hasKids, close }: { item: TodoRow; jobs: Job[]; mains: MainPick[]; hasKids: boolean; close: () => void }) {
  const was = {
    title: item.title, notes: item.notes ?? "", planned_for: item.planned_for ?? "", due_date: item.due_date ?? "",
    project_id: item.project_id ?? "", parent_id: item.parent_id ?? "",
  };
  // What it was when the form opened: only the boxes changed here are saved.
  const [start] = useState(was);
  const [v, setV] = useState(was);
  const [sure, setSure] = useState(false);
  const { error, pending, run } = useSave();
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));
  const main = mains.find((m) => m.id === v.parent_id);
  const save = () => {
    const change: ItemChange = {};
    for (const k of Object.keys(v) as (keyof typeof v)[]) if (v[k] !== start[k]) change[k] = v[k];
    run(() => saveItem(item.id, change), close);
  };
  return (
    <form className="todo-edit stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label>Item<input value={v.title} onChange={set("title")} required maxLength={500} /></label>
      <label>Notes<textarea rows={3} value={v.notes} onChange={set("notes")} /></label>
      <div className="todo-fields">
        <label>Do it on<input type="date" value={v.planned_for} onChange={set("planned_for")} /></label>
        <label>Due<input type="date" value={v.due_date} onChange={set("due_date")} /></label>
        <label>Job
          <select value={v.parent_id ? main?.project_id ?? v.project_id : v.project_id} disabled={!!v.parent_id} onChange={set("project_id")}>
            <option value="">General (no job)</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </label>
        {!hasKids && !item.assigned_sub_id && (
          <label>Under main task
            <MainSelect value={v.parent_id} onChange={(id) => setV((o) => ({ ...o, parent_id: id }))} mains={mains} projectId={item.project_id} exclude={item.id} />
          </label>
        )}
      </div>
      <div className="row">
        <button className="btn primary small" disabled={pending}>{pending ? "Saving" : "Save"}</button>
        <button type="button" className="btn small" onClick={close}>Cancel</button>
        <span className="spacer" />
        {sure ? (
          <>
            <span className="small">{hasKids ? "Delete it? Its subtasks stay on the list." : "Delete it for good?"}</span>
            <button type="button" className="btn small danger" disabled={pending} onClick={() => run(() => removeItem(item.id))}>Yes, delete</button>
            <button type="button" className="btn small" onClick={() => setSure(false)}>Keep</button>
          </>
        ) : <button type="button" className="btn small danger" onClick={() => setSure(true)}>Delete</button>}
      </div>
      <Problem text={error} />
    </form>
  );
}

function AddSubtasks({ item, loose, close }: { item: TodoRow; loose: { id: string; title: string }[]; close: () => void }) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const box = useRef<HTMLInputElement>(null);
  const { error, pending, run } = useSave();
  const ids = picked.filter((id) => loose.some((l) => l.id === id));
  return (
    <div className="todo-edit stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(() => addItems({ text, parentId: item.id }), () => { setText(""); box.current?.focus(); }); }}>
        <input ref={box} autoFocus className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="New subtask" aria-label={`New subtask under ${item.title}`} />
        <button className="btn primary small" disabled={pending}>Add</button>
        <button type="button" className="btn small" onClick={close}>Close</button>
      </form>
      {loose.length > 0 && (
        <details>
          <summary className="small">Or pick from items already on this job ({loose.length})</summary>
          <div className="todo-picks">
            {loose.map((l) => (
              <label key={l.id} className="check">
                <input type="checkbox" checked={picked.includes(l.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, l.id] : p.filter((x) => x !== l.id)))} />
                {l.title}
              </label>
            ))}
          </div>
          <button type="button" className="btn small" disabled={pending || !ids.length} onClick={() => run(() => putUnder(item.id, ids), () => setPicked([]))}>
            Put {ids.length || ""} under this task
          </button>
        </details>
      )}
      <Problem text={error} />
    </div>
  );
}

export type TodoItemProps = {
  item: TodoRow;
  kids?: TodoRow[];
  /** Subtask counts, whatever the search is hiding. */
  count?: { done: number; all: number };
  jobs: Job[];
  mains: MainPick[];
  /** Items on the same job that could go under this one. */
  loose?: { id: string; title: string }[];
  subNames: Record<string, string>;
  today: string;
  /** Shown under the title in the By day view, where items aren't grouped. */
  jobName?: string;
  mainTitle?: string;
  /** Something to order ahead: what it's for. Its name and date are changed on the schedule. */
  why?: string;
};

export function TodoItem(p: TodoItemProps) {
  const { item, kids = [], count, today } = p;
  const [open, setOpen] = useState<"edit" | "sub" | "notes" | null>(null);
  const { error, pending, run } = useSave();
  const done = !!item.done_at;
  const all = count?.all ?? 0;
  const left = all - (count?.done ?? 0);
  const when = item.planned_for ?? item.due_date;
  const toggle = (what: "edit" | "sub" | "notes") => setOpen((o) => (o === what ? null : what));
  const facts = [
    p.jobName,
    p.mainTitle && `Part of: ${p.mainTitle}`,
    p.why,
    item.kind === "punch" && "Punch list",
    item.kind === "warranty" && "Warranty repair",
    item.location,
    item.assigned_sub_id && `With ${p.subNames[item.assigned_sub_id] ?? "a sub"}`,
  ].filter(Boolean).join(" · ");
  return (
    <li className={`task-row${done ? " done" : ""}${all ? " main" : ""}`}>
      <div className="todo-line">
        <button type="button" className={`tick${done ? " on" : ""}`} disabled={pending} title={done ? "Mark not done" : "Done"} aria-label={`${done ? "Mark not done" : "Done"}: ${item.title}`} onClick={() => run(() => setItemDone(item.id, !done))}>✓</button>
        <div className="grow">
          <div className="todo-title">{item.title}</div>
          <div className="small muted">
            {all > 0 && <strong className="todo-count">{count!.done} of {all} done</strong>}
            {facts}
          </div>
          {all > 0 && <div className="progress" aria-hidden="true"><span style={{ width: `${Math.round((count!.done / all) * 100)}%` }} /></div>}
          {all > 0 && left === 0 && !done && <div className="small todo-ready">Every subtask is done. Check this off when it&apos;s finished.</div>}
        </div>
        {when && !done && <span className={`small nowrap todo-when${when < today ? " late" : ""}`}>{when === today ? "Today" : date(when)}{item.due_date && item.planned_for && item.due_date !== item.planned_for ? <span className="muted"> · due {date(item.due_date)}</span> : null}</span>}
        <div className="todo-buttons">
          {item.notes && <button type="button" className="btn small" aria-expanded={open === "notes"} onClick={() => toggle("notes")}>Notes</button>}
          {!item.parent_id && !item.assigned_sub_id && !item.lead_weeks && !done && <button type="button" className="btn small" aria-expanded={open === "sub"} onClick={() => toggle("sub")}>+ Subtask</button>}
          {item.lead_weeks
            ? <Link className="btn small" href={`/projects/${item.project_id}/schedule#order-ahead`}>Schedule</Link>
            : <button type="button" className="btn small" aria-expanded={open === "edit"} onClick={() => toggle("edit")}>Edit</button>}
        </div>
      </div>
      <Problem text={error} />
      {open === "notes" && <p className="small todo-notes">{item.notes}</p>}
      {open === "edit" && <EditItem item={item} jobs={p.jobs} mains={p.mains} hasKids={all > 0} close={() => setOpen(null)} />}
      {kids.length > 0 && (
        <ul className="todo-kids">
          {kids.map((k) => <TodoItem key={k.id} item={k} jobs={p.jobs} mains={p.mains} subNames={p.subNames} today={today} />)}
        </ul>
      )}
      {open === "sub" && <AddSubtasks item={item} loose={p.loose ?? []} close={() => setOpen(null)} />}
    </li>
  );
}
