import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { money } from "@/lib/format";
import { ProjectTabs } from "../ProjectTabs";
import { buildScopeMap, missingFromJob, STATE_LABEL, type ItemState, type MapAnswer, type MapAward, type MapItem, type MapPackage, type MapRow } from "@/lib/scope-map";
import { addMissedItem, setItemOwner } from "../../scope-map-actions";

export const metadata = { title: "Who owns it" };

const BADGE: Record<ItemState, string> = {
  gap: "lost",
  double: "open",
  extra: "open",
  unanswered: "draft",
  open: "draft",
  handled: "approved",
  owned: "approved",
};
const WHY: Record<ItemState, string> = {
  gap: "It's on an awarded package, and no awarded sub has it in their price.",
  double: "More than one awarded sub has it in their price. Make sure you don't pay for it twice.",
  extra: "Only priced as an extra. Check whether you accepted that price, or someone else has it.",
  unanswered: "The awarded sub never answered this item. Ask them.",
  open: "No package with this item is awarded yet.",
  handled: "",
  owned: "",
};

const names = (xs: { sub: string; package: string }[]) => xs.map((x) => `${x.sub} (${x.package})`).join(", ");

function What({ r }: { r: MapRow }) {
  const parts: string[] = [];
  if (r.carriedBy.length) parts.push(`In the price: ${names(r.carriedBy)}`);
  if (r.pricedBy.length) parts.push(`Priced extra: ${r.pricedBy.map((x) => `${x.sub} ${x.amount != null ? money(x.amount) : ""}`.trim()).join(", ")}`);
  if (r.leftOutBy.length) parts.push(`Left out: ${names(r.leftOutBy)}`);
  if (r.unansweredBy.length) parts.push(`No answer: ${names(r.unansweredBy)}`);
  if (!parts.length) parts.push(`On ${r.packages.join(", ")}`);
  return (
    <div className="small">
      {parts.map((p) => (
        <div key={p}>{p}</div>
      ))}
    </div>
  );
}

function OwnerForm({ projectId, r }: { projectId: string; r: MapRow }) {
  return (
    <form action={setItemOwner} className="row" style={{ gap: "0.35rem", alignItems: "center" }}>
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="item_key" value={r.key} />
      <input
        name="handled_by"
        aria-label={`Who handles ${r.label}`}
        defaultValue={r.handledBy ?? ""}
        placeholder={r.state === "double" ? "Both, each their own" : "Us, owner, a sub…"}
        style={{ width: "11rem" }}
        list="handled-by-options"
      />
      <button className="btn small">Save</button>
      {r.handledBy ? (
        <button className="btn small" name="clear" value="1">
          Clear
        </button>
      ) : null}
    </form>
  );
}

function Table({ projectId, rows, owners }: { projectId: string; rows: MapRow[]; owners: boolean }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Item</th>
          <th>Status</th>
          <th>What the subs said</th>
          <th>{owners ? "Who handles it" : "Handled by"}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>
              {r.label}
              {WHY[r.state] ? <div className="small muted">{WHY[r.state]}</div> : null}
            </td>
            <td>
              <span className={`badge ${BADGE[r.state]}`}>{r.state === "handled" ? `Handled: ${r.handledBy}` : STATE_LABEL[r.state]}</span>
            </td>
            <td>
              <What r={r} />
            </td>
            <td>{owners || r.handledBy ? <OwnerForm projectId={projectId} r={r} /> : <span className="muted">—</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function ScopeMapPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { id } = await params;
  const { ok, error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, number").eq("id", id).maybeSingle();
  if (!project) notFound();

  const [{ data: scopes }, { data: contracts }, { data: overrides }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, status, description").eq("project_id", id).order("created_at"),
    supabase.from("subcontracts").select("scope_id, sub_id").eq("project_id", id),
    supabase.from("scope_map_owners").select("item_key, handled_by, note").eq("project_id", id),
  ]);
  const scopeIds = (scopes ?? []).map((s) => s.id as string);
  const [{ data: items }, { data: bids }, { data: subs }] = scopeIds.length
    ? await Promise.all([
        supabase.from("scope_items").select("id, scope_id, label, is_alternate").in("scope_id", scopeIds).order("sort"),
        supabase.from("sub_bids").select("id, scope_id, sub_id, status").in("scope_id", scopeIds),
        supabase.from("subs").select("id, name"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));

  // Who got each package: a subcontract on it, or a bid marked awarded.
  const awards: MapAward[] = [];
  const seen = new Set<string>();
  const add = (scopeId: string | null, subId: string) => {
    if (!scopeId || seen.has(`${scopeId}:${subId}`)) return;
    seen.add(`${scopeId}:${subId}`);
    const bid = (bids ?? []).find((b) => b.scope_id === scopeId && b.sub_id === subId);
    awards.push({ scope_id: scopeId, sub_id: subId, sub: subName.get(subId) ?? "A sub", bid_id: (bid?.id as string | undefined) ?? null });
  };
  for (const c of contracts ?? []) add(c.scope_id as string | null, c.sub_id as string);
  for (const b of bids ?? []) if (b.status === "awarded") add(b.scope_id as string, b.sub_id as string);

  const bidIds = awards.map((a) => a.bid_id).filter((x): x is string => Boolean(x));
  const { data: answers } = bidIds.length
    ? await supabase.from("bid_item_answers").select("bid_id, item_id, answer, amount").in("bid_id", bidIds)
    : { data: [] };

  const rows = buildScopeMap({
    packages: (scopes ?? []) as MapPackage[],
    items: (items ?? []) as MapItem[],
    awards,
    answers: ((answers ?? []) as MapAnswer[]).map((a) => ({ ...a, amount: a.amount == null ? null : Number(a.amount) })),
    overrides: (overrides ?? []) as { item_key: string; handled_by: string; note: string | null }[],
  });
  const problems = rows.filter((r) => ["gap", "double", "extra", "unanswered"].includes(r.state));
  const rest = rows.filter((r) => !problems.includes(r));
  const count = (s: ItemState) => rows.filter((r) => r.state === s).length;
  const missed = missingFromJob([
    ...(items ?? []).map((i) => i.label as string),
    ...(scopes ?? []).flatMap((s) => [s.title as string, (s.description as string | null) ?? ""]),
  ]);
  const openPackages = (scopes ?? []).filter((s) => s.status !== "closed");

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>#{project.number as number} {project.name as string}</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>Who owns it</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Every item on this job&apos;s bid checklists and which awarded sub has it in their price. Red is a gap between trades, gold may be paid twice.
          </p>
        </div>
      </div>
      <ProjectTabs id={id} active="scope-map" />
      {ok ? <p className="success">{ok}</p> : null}
      {error ? <p className="error">{error}</p> : null}

      {(scopes ?? []).length === 0 ? (
        <div className="card">
          <p style={{ margin: 0 }}>
            No bid packages yet. <Link href={`/projects/${id}/scopes`}>Add the trades on the Bids page</Link>, and their checklists show up here.
          </p>
        </div>
      ) : (
        <>
          <div className="stats" style={{ marginBottom: "1rem" }}>
            <div className="stat"><div className="label">Nobody owns it</div><div className="value" style={{ color: count("gap") ? "var(--bad)" : undefined }}>{count("gap")}</div></div>
            <div className="stat"><div className="label">Two subs carry it</div><div className="value">{count("double")}</div></div>
            <div className="stat"><div className="label">Only priced extra</div><div className="value">{count("extra")}</div></div>
            <div className="stat"><div className="label">Not answered</div><div className="value">{count("unanswered")}</div></div>
            <div className="stat"><div className="label">Not awarded yet</div><div className="value">{count("open")}</div></div>
            <div className="stat"><div className="label">Owned or handled</div><div className="value">{count("owned") + count("handled")}</div></div>
          </div>

          <datalist id="handled-by-options">
            <option value="Us" />
            <option value="Owner supplies" />
            <option value="Both, each their own" />
            <option value="Not needed on this job" />
            {[...new Set(awards.map((a) => a.sub))].map((s) => <option key={s} value={s} />)}
          </datalist>

          <h2>Look at these first</h2>
          <section className="card table-wrap">
            {problems.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>No gaps or doubles on the awarded packages.</p>
            ) : (
              <Table projectId={id} rows={problems} owners />
            )}
            <p className="small muted" style={{ marginBottom: 0 }}>
              If you or someone outside the bids handles an item, type who in the box and it turns green. Clearing it goes back to what the subs said.
            </p>
          </section>

          {missed.length > 0 && (
            <>
              <h2>Often missed between trades</h2>
              <section className="card table-wrap">
                <p className="small muted" style={{ marginTop: 0 }}>None of this job&apos;s packages mention these. Add each one to the package that should carry it, or ignore it if it doesn&apos;t apply.</p>
                <table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Usually</th>
                      <th>Add to a package&apos;s checklist</th>
                    </tr>
                  </thead>
                  <tbody>
                    {missed.map((m) => (
                      <tr key={m.label}>
                        <td>{m.label}</td>
                        <td className="small muted">{m.usually}</td>
                        <td>
                          <form action={addMissedItem} className="row" style={{ gap: "0.35rem", alignItems: "center" }}>
                            <input type="hidden" name="project_id" value={id} />
                            <input type="hidden" name="label" value={m.label} />
                            <select name="scope_id" aria-label={`Package for ${m.label}`} required defaultValue="">
                              <option value="" disabled>Pick a package…</option>
                              {openPackages.map((s) => <option key={s.id as string} value={s.id as string}>{s.title as string}</option>)}
                            </select>
                            <button className="btn small">Add</button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </>
          )}

          <details className="card" open={problems.length === 0}>
            <summary><strong>Everything else</strong> <span className="muted small">({rest.length} items owned, handled or not awarded yet)</span></summary>
            <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
              <Table projectId={id} rows={rest} owners={false} />
            </div>
          </details>
        </>
      )}
    </>
  );
}
