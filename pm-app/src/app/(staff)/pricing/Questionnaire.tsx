"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { QUESTION_SECTIONS, type Facts, type Question } from "@/lib/ballpark";
import { saveBuilding, type SaveState } from "./actions";

type JobChoice = { id: string; name: string };

/** The building questionnaire: a new idea, or one of the jobs. Only the name and square feet are needed. */
export function Questionnaire({ id, name, projectId, facts, jobs }: { id?: string; name: string; projectId: string | null; facts: Facts; jobs: JobChoice[] }) {
  const [state, action, pending] = useActionState<SaveState, FormData>(saveBuilding, {});
  const [job, setJob] = useState(projectId ?? "");
  const [island, setIsland] = useState(facts.island === "Yes");

  // Submitted by hand so React doesn't clear the form when an answer needs fixing.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };

  return (
    <form onSubmit={onSubmit} className="stack">
      {id ? <input type="hidden" name="id" value={id} /> : null}
      <div className="card stack">
        <div className="form-grid">
          {jobs.length ? (
            <label>
              Is it one of your jobs?
              <select name="project_id" value={job} onChange={(e) => setJob(e.target.value)}>
                <option value="">No, just an idea</option>
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {job ? null : (
            <label>
              Name it
              <input name="name" defaultValue={name} required maxLength={120} placeholder="e.g. Ranch on the corner lot" />
            </label>
          )}
        </div>
        {job ? (
          <p className="muted small" style={{ margin: 0 }}>
            Building type, square feet and units are saved on the job too.
          </p>
        ) : null}
      </div>
      {QUESTION_SECTIONS.map((s) => (
        <fieldset key={s.title} className="card stack" style={{ margin: 0, minWidth: 0 }}>
          <legend style={{ fontWeight: 700, float: "left", padding: 0 }}>{s.title}</legend>
          {s.note ? (
            <p className="muted small" style={{ margin: 0, clear: "both" }}>
              {s.note}
            </p>
          ) : null}
          <div className="form-grid" style={{ clear: "both" }}>
            {s.questions.map((q) =>
              !island && (q.key === "island_length" || q.key === "island_width") ? null : (
                <Field key={q.key} q={q} value={facts[q.key]} onPick={q.key === "island" ? (v) => setIsland(v === "Yes") : undefined} />
              ),
            )}
          </div>
        </fieldset>
      ))}
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      <div>
        <button className="btn primary" disabled={pending}>
          {pending ? "Saving…" : "Save and see the ballpark"}
        </button>
      </div>
    </form>
  );
}

function Field({ q, value, onPick }: { q: Question; value: string | number | undefined; onPick?: (v: string) => void }) {
  const hint = q.hint ? <span className="small muted">{q.hint}</span> : null;
  if (q.kind === "choice") {
    const saved = value === undefined ? "" : String(value);
    return (
      <label>
        {q.label}
        <select name={q.key} defaultValue={saved || (q.key === "lot_unit" ? "Acres" : "")} onChange={onPick ? (e) => onPick(e.target.value) : undefined}>
          {q.key === "lot_unit" ? null : <option value="">Not sure yet</option>}
          {saved && !q.options.includes(saved) ? <option value={saved}>{saved}</option> : null}
          {q.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        {hint}
      </label>
    );
  }
  return (
    <label>
      {q.label}
      <input name={q.key} inputMode="decimal" defaultValue={value ?? ""} required={q.required} />
      {hint}
    </label>
  );
}
