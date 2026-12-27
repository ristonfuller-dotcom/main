"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { QUESTION_SECTIONS, QUESTIONS, type Facts, type Question } from "@/lib/ballpark";
import { fillIn, MAPS, PLANS, typed, withoutMaps, type Answers, type Source } from "@/lib/fill-in";
import type { ScanResult } from "@/lib/plan-scan";
import { answersFromLot, hasSite, readSite, utilityHints, type LotReport } from "@/lib/site";
import { saveBuilding, type SaveState } from "./actions";
import { LotLookup } from "./LotLookup";
import { ScanPlans } from "./ScanPlans";
import { SiteCard } from "./SiteCard";

type JobChoice = { id: string; name: string; address: string | null };

const LABELS = new Map(QUESTIONS.map((q) => [q.key, q.label]));

/**
 * The building questionnaire: a new idea, or one of the jobs. Only the name and square feet are needed.
 * Scan plans and Look up the lot fill in blanks. They never write over an answer that's already there.
 */
export function Questionnaire({
  id,
  name,
  projectId,
  facts,
  jobs,
  canScan,
}: {
  id?: string;
  name: string;
  projectId: string | null;
  facts: Facts;
  jobs: JobChoice[];
  canScan: boolean;
}) {
  const [state, action, pending] = useActionState<SaveState, FormData>(saveBuilding, {});
  const [job, setJob] = useState(projectId ?? "");
  const [form, setForm] = useState<Answers>(() => ({
    values: {
      lot_unit: "Acres",
      ...Object.fromEntries(QUESTIONS.filter((q) => facts[q.key] !== undefined).map((q) => [q.key, String(facts[q.key])])),
    },
    sources: {},
  }));
  const { values, sources } = form;
  const [site, setSite] = useState(() => readSite(facts.site));
  // A scan takes minutes and people keep typing, so its answers go up against what the form says when they arrive.
  const latest = useRef(form);
  useEffect(() => {
    latest.current = form;
  }, [form]);

  // Submitted by hand so React doesn't clear the form when an answer needs fixing.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };

  const onScan = (r: ScanResult) => {
    if (r.sitework.length) setSite((s) => ({ ...s, sitework: r.sitework }));
    const next = fillIn(
      latest.current,
      r.answers.map((a) => ({ ...a, from: a.sheet || PLANS })),
    );
    setForm(next);
    return next;
  };
  const onLot = (lot: LotReport) => {
    setSite((s) => ({ ...s, lot }));
    setForm((f) => fillIn(withoutMaps(f), answersFromLot(lot).map((a) => ({ ...a, from: MAPS, sure: true })), utilityHints(lot)));
  };
  const dropSite = () => {
    setSite({});
    setForm(withoutMaps);
  };

  return (
    <div className="stack">
      <div className="fill-in">
        <ScanPlans enabled={canScan} onScan={onScan} />
        <LotLookup start={site.lot?.address || jobs.find((j) => j.id === job)?.address || ""} onLot={onLot} />
      </div>
      <SiteCard site={site} onRemove={dropSite} />
      <form onSubmit={onSubmit} className="stack">
        {id ? <input type="hidden" name="id" value={id} /> : null}
        {hasSite(site) ? <input type="hidden" name="site" value={JSON.stringify(site)} /> : null}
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
                values.island !== "Yes" && (q.key === "island_length" || q.key === "island_width") ? null : (
                  <Field key={q.key} q={q} value={values[q.key] ?? ""} source={sources[q.key]} onType={(v) => setForm((f) => typed(f, q.key, v))} />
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
    </div>
  );
}

function Field({ q, value, source, onType }: { q: Question; value: string; source?: Source; onType: (v: string) => void }) {
  const hint = q.hint ? <span className="small muted">{q.hint}</span> : null;
  return (
    <div className="answer">
      <label>
        {q.label}
        {q.kind === "choice" ? (
          <select name={q.key} value={value} onChange={(e) => onType(e.target.value)}>
            {q.key === "lot_unit" ? null : <option value="">Not sure yet</option>}
            {value && !q.options.includes(value) ? <option value={value}>{value}</option> : null}
            {q.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          <input name={q.key} inputMode="decimal" value={value} onChange={(e) => onType(e.target.value)} required={q.required} />
        )}
        {hint}
      </label>
      {source ? <SourceNote source={source} label={LABELS.get(q.key) ?? q.label} onUse={onType} /> : null}
    </div>
  );
}

function SourceNote({ source: s, label, onUse }: { source: Source; label: string; onUse: (v: string) => void }) {
  if (s.hint) return <div className="small from check">{s.note}</div>;
  const note = s.note ? ` (${s.note})` : "";
  if (s.suggest !== undefined) {
    const says = Number.isNaN(Number(s.suggest)) ? s.suggest : Number(s.suggest).toLocaleString("en-US");
    return (
      <div className="small from differs">
        {s.from.charAt(0).toUpperCase() + s.from.slice(1)} {s.from === MAPS || s.from === PLANS ? "say" : "says"} <strong>{says}</strong>
        {note}.{" "}
        <button type="button" className="btn small" aria-label={`Use ${says} for ${label}`} onClick={() => onUse(s.suggest!)}>
          Use it
        </button>
      </div>
    );
  }
  return (
    <div className={`small from${s.sure ? "" : " check"}`}>
      {s.sure ? "From" : "Worked out from"} {s.from}
      {note}
      {s.sure ? "" : ". Check this one."}
    </div>
  );
}
