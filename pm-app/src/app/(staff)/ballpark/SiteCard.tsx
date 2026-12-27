import { excavationLines, hasSite, utilityLines, type SiteLine, type SiteNotes } from "@/lib/site";
import { date } from "@/lib/format";

/** What the maps and the site plan say about the lot: excavation, utilities, and quantities off the plans. */
export function SiteCard({ site, onRemove }: { site: SiteNotes; onRemove: () => void }) {
  if (!hasSite(site)) return null;
  const { lot, sitework } = site;
  return (
    <div className="card stack">
      {lot ? (
        <>
          <div>
            <strong>{lot.address || lot.legal || lot.account}</strong>
            <div className="small muted">
              {[`Tax account ${lot.account}`, lot.acres ? `${lot.acres} acres` : null].filter(Boolean).join(" · ")}
            </div>
          </div>
          <Lines title="For excavation" lines={excavationLines(lot)} />
          <Lines title="Utilities" lines={utilityLines(lot)} />
        </>
      ) : null}
      {sitework?.length ? (
        <div>
          <h3 style={{ marginBottom: "0.25rem" }}>Sitework on the plans</h3>
          <div className="table-wrap">
            <table>
              <tbody>
                {sitework.map((s, i) => (
                  <tr key={i}>
                    <td>{s.item}</td>
                    <td className="right" style={{ whiteSpace: "nowrap" }}>
                      <strong>{s.quantity}</strong>
                    </td>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>
                      {s.sheet}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {lot ? (
        <p className="small muted" style={{ margin: 0 }}>
          From borough, state and USGS maps{lot.checkedOn ? `, looked up ${date(lot.checkedOn)}` : ""}. Good for planning, but they don&apos;t replace a soils
          test or a survey. Where MEA&apos;s and ENSTAR&apos;s lines run isn&apos;t public. Call 811 before you dig.
        </p>
      ) : null}
      <div>
        <button type="button" className="btn small" onClick={onRemove}>
          {lot && sitework?.length ? "Remove the lot and sitework" : lot ? "Remove this lot" : "Remove the sitework"}
        </button>
      </div>
    </div>
  );
}

function Lines({ title, lines }: { title: string; lines: SiteLine[] }) {
  return (
    <div>
      <h3 style={{ marginBottom: "0.25rem" }}>{title}</h3>
      <dl className="site-lines">
        {lines.map((l, i) => (
          <div key={i}>
            <dt>{l.label}</dt>
            <dd>
              {l.text}
              {l.link ? (
                <>
                  {". "}
                  <a href={l.link.href} target="_blank" rel="noreferrer">
                    {l.link.label}
                  </a>
                </>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
