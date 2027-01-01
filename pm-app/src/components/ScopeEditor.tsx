"use client";

import { useRef, useState } from "react";
import type { StartingScope } from "@/lib/scope-start";

type Row = { id: number; text: string };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One list of lines: type over any of them, press Enter for the next, or tap an idea to add it. */
function LineList({ name, title, hint, rows, set, next, ideas }: { name: string; title: string; hint: string; rows: Row[]; set: (r: Row[]) => void; next: () => number; ideas: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const focus = (id: number) => requestAnimationFrame(() => box.current?.querySelector<HTMLTextAreaElement>(`[data-row="${id}"]`)?.focus());
  const addAfter = (at: number, texts: string[] = [""]) => {
    const fresh = texts.map((text) => ({ id: next(), text }));
    set([...rows.slice(0, at + 1), ...fresh, ...rows.slice(at + 1)]);
    focus(fresh.at(-1)!.id);
  };
  const edit = (i: number, value: string) => {
    const [first, ...more] = value.split(/\r?\n/);
    // A pasted list becomes one line each.
    if (more.length) {
      const fresh = more.filter((t) => t.trim()).map((text) => ({ id: next(), text }));
      set([...rows.slice(0, i), { ...rows[i], text: first }, ...fresh, ...rows.slice(i + 1)]);
      if (fresh.length) focus(fresh.at(-1)!.id);
    } else set(rows.map((r, n) => (n === i ? { ...r, text: value } : r)));
  };
  const left = ideas.filter((t) => !rows.some((r) => same(r.text, t)));
  return (
    <div className="scope-list" ref={box}>
      <h3>{title}</h3>
      <div className="small muted">{hint}</div>
      {rows.map((r, i) => (
        <div key={r.id} className="scope-line">
          <textarea
            name={name}
            rows={1}
            data-row={r.id}
            value={r.text}
            aria-label={`${title}, line ${i + 1}`}
            onChange={(e) => edit(i, e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (r.text.trim()) addAfter(i);
            }}
          />
          <button type="button" className="btn small" aria-label={`Remove: ${r.text || "empty line"}`} onClick={() => set(rows.filter((x) => x.id !== r.id))}>×</button>
        </div>
      ))}
      <div><button type="button" className="btn small" onClick={() => addAfter(rows.length - 1)}>+ Add a line</button></div>
      {left.length > 0 && (
        <div className="scope-ideas">
          <span className="small muted">Tap to add:</span>
          {left.map((t) => (
            <button key={t} type="button" className="scope-idea" onClick={() => set([...rows.filter((r) => r.text.trim()), { id: next(), text: t }])}>+ {t}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The whole scope of work for one trade, in one place: what the sub does and prices,
 * what we provide, and anything else they should know. Nothing is saved until the form is.
 */
export function ScopeEditor({
  lines,
  provided,
  notes,
  alternates,
  ideas,
  provideIdeas,
  start,
}: {
  lines: string[];
  provided: string[];
  notes: string;
  alternates: string[];
  ideas: string[];
  provideIdeas: string[];
  /** The scope this trade had on an earlier job, offered when it's different from what's here. */
  start: StartingScope | null;
}) {
  const n = useRef(lines.length + provided.length);
  const next = () => n.current++;
  const [work, setWork] = useState<Row[]>(() => lines.map((text, id) => ({ id, text })));
  const [ours, setOurs] = useState<Row[]>(() => provided.map((text, i) => ({ id: lines.length + i, text })));
  const [alts, setAlts] = useState(alternates.join("\n"));
  const [swapped, setSwapped] = useState(false);
  return (
    <div className="stack">
      {start && !swapped && (
        <div className="row small">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setWork(start.lines.map((text) => ({ id: next(), text })));
              setOurs(start.provided.map((text) => ({ id: next(), text })));
              setAlts(start.alternates.join("\n"));
              setSwapped(true);
            }}
          >
            {start.from ? `Use the scope from ${start.from}` : "Start with a clean list"}
          </button>
          <span className="muted">Replaces both lists below. Nothing changes until you save.</span>
        </div>
      )}
      {swapped && <p className="notice small" style={{ margin: 0 }}>{start?.from ? `This is the scope from ${start.from}.` : "This is a clean list."} Save to keep it, or reload the page to go back.</p>}
      <div className="scope-cols">
        <LineList name="lines" title="The sub does" hint="One job per line. Each sub marks every line in their price, not included, or priced separately." rows={work} set={setWork} next={next} ideas={ideas} />
        <LineList name="provided" title="We provide" hint="What the sub should leave out of their price." rows={ours} set={setOurs} next={next} ideas={provideIdeas} />
      </div>
      <label>
        Anything else they should know (optional)
        <textarea name="notes" defaultValue={notes} rows={3} className="scope-notes" />
      </label>
      <details open={alternates.length > 0}>
        <summary className="small">Optional extras you want a separate price for</summary>
        <textarea name="alternates" value={alts} onChange={(e) => setAlts(e.target.value)} rows={2} aria-label="Optional extras, one per line" placeholder="One per line, e.g. Upgrade to 2x6 exterior walls" style={{ marginTop: "0.5rem", width: "100%" }} />
      </details>
    </div>
  );
}
