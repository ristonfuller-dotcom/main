import { readScopeText } from "@/lib/scope-start";

/** The scope of work to read, the same on the send page, the package and the sub's side. */
export function ScopeSheet({ description, items, pdf, who = "The sub does" }: { description: string | null; items: { label: string; is_alternate: boolean }[]; pdf: string; who?: string }) {
  const { notes, provided } = readScopeText(description);
  const list = (l: string[]) => <ul className="scope-read">{l.map((x) => <li key={x}>{x}</li>)}</ul>;
  const work = items.filter((i) => !i.is_alternate).map((i) => i.label);
  const alts = items.filter((i) => i.is_alternate).map((i) => i.label);
  return (
    <div className="stack">
      {work.length ? <div><strong>{who}</strong>{list(work)}</div> : notes ? null : <p style={{ margin: 0 }}>Everything for this trade shown on the plans.</p>}
      {provided.length > 0 && <div><strong>We provide</strong>{list(provided)}</div>}
      {alts.length > 0 && <div><strong>Optional extras, priced separately</strong>{list(alts)}</div>}
      {notes && <div><strong>Notes</strong><p style={{ whiteSpace: "pre-wrap", margin: "0.25rem 0 0" }}>{notes}</p></div>}
      <div><a className="btn small" href={pdf} target="_blank" rel="noopener noreferrer">Print or save as PDF</a></div>
    </div>
  );
}
