import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/auth";
import { date, money } from "@/lib/format";
import { JOB_COST_TYPES, TYPE_HELP, TYPE_LABEL } from "@/lib/cost-groups";
import { DEFAULT_GROUPS } from "@/lib/start-like";
import { pickGroups, planStartLike } from "@/lib/start-like-load";
import { startJobLike } from "../../actions";

export const metadata = { title: "Start a job like a past one" };

type SP = {
  from?: string;
  name?: string;
  sf?: string;
  units?: string;
  start?: string;
  bid_due?: string;
  set?: string;
  packages?: string;
  invite?: string;
  schedule?: string;
  budget?: string;
  groups?: string | string[];
  error?: string;
};

const n = (v: string | undefined) => {
  const x = Number(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(x) && x > 0 ? x : 0;
};
const isDate = (v: string | undefined) => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));

export default async function StartLikePage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireStaff();
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: jobs } = await supabase
    .from("projects")
    .select("id, name, number, status, square_feet")
    .order("created_at", { ascending: false });

  // Ticked by default the first time; after that, the boxes as the form sent them.
  const first = !sp.set;
  const on = (v: string | undefined) => (first ? true : v === "on");
  const opts = {
    packages: on(sp.packages),
    invite: on(sp.invite),
    schedule: on(sp.schedule),
    budget: on(sp.budget),
    groups: first ? DEFAULT_GROUPS : pickGroups([sp.groups ?? []].flat()),
  };
  const sf = n(sp.sf);
  const units = n(sp.units);
  const start = isDate(sp.start) ? sp.start! : null;
  const plan = sp.from
    ? await planStartLike(supabase, {
        from: sp.from,
        squareFeet: sf || null,
        start,
        schedule: opts.schedule,
        groups: opts.budget ? opts.groups : [],
      })
    : null;
  const src = plan?.source;
  const budgetTotal = plan ? plan.budget.lines.reduce((s, l) => s + l.amount, 0) : 0;
  const pastTotal = plan ? plan.budget.lines.reduce((s, l) => s + l.past, 0) : 0;
  const invites = plan ? plan.packages.reduce((s, p) => s + p.invited, 0) : 0;
  const dated = plan ? plan.tasks.filter((t) => t.start_date) : [];
  const finish = dated.length ? dated.map((t) => t.end_date!).reduce((a, b) => (b > a ? b : a)) : null;

  // The preview's settings, handed to the create step so "back" keeps them.
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries({ from: sp.from, name: sp.name, sf: sp.sf, units: sp.units, start: sp.start, bid_due: sp.bid_due })) if (v) query.set(k, v);
  query.set("set", "1");
  for (const k of ["packages", "invite", "schedule", "budget"] as const) if (opts[k]) query.set(k, "on");
  for (const g of opts.groups) query.append("groups", g);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href="/projects/new">New job</Link>
      </div>
      <h1>Start a job like a past one</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Pick a past job. The new job gets its bid packages, its schedule with the days each task really took, and a
        starting budget scaled to the new square feet. Nothing is sent to anyone.
      </p>
      {sp.error ? <p className="error">{sp.error}</p> : null}

      <form method="get" className="card stack">
        <input type="hidden" name="set" value="1" />
        <div className="row">
          <label style={{ flex: 2 }}>
            Start from
            <select name="from" defaultValue={sp.from ?? ""} required>
              <option value="" disabled>Pick a past job…</option>
              {(jobs ?? []).map((j) => (
                <option key={j.id as string} value={j.id as string}>
                  #{j.number as number} {j.name as string}
                  {Number(j.square_feet) > 0 ? ` (${Number(j.square_feet).toLocaleString()} sf)` : ""}
                </option>
              ))}
            </select>
          </label>
          <label style={{ flex: 2 }}>New job name<input name="name" defaultValue={sp.name ?? ""} placeholder="Hyer Spur Bldg B" /></label>
        </div>
        <div className="row">
          <label>Square feet<input name="sf" inputMode="decimal" defaultValue={sp.sf ?? ""} placeholder="7,682" /></label>
          <label>Units<input name="units" inputMode="numeric" defaultValue={sp.units ?? ""} placeholder="optional" /></label>
          <label>Schedule starts<input name="start" type="date" defaultValue={sp.start ?? ""} /></label>
          <label>Bids due<input name="bid_due" type="date" defaultValue={sp.bid_due ?? ""} /></label>
        </div>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small muted">Copy</legend>
          <label className="check"><input type="checkbox" name="packages" defaultChecked={opts.packages} /> Bid packages with their scope checklists (as drafts)</label>
          <label className="check" style={{ marginLeft: "1.5rem" }}><input type="checkbox" name="invite" defaultChecked={opts.invite} /> Invite the same subs</label>
          <label className="check"><input type="checkbox" name="schedule" defaultChecked={opts.schedule} /> Schedule, with the days each task really took</label>
          <label className="check"><input type="checkbox" name="budget" defaultChecked={opts.budget} /> Starting budget from what each category really cost</label>
          <div className="row" style={{ marginLeft: "1.5rem" }}>
            {JOB_COST_TYPES.map((g) => (
              <label key={g} className="check small" title={TYPE_HELP[g]}>
                <input type="checkbox" name="groups" value={g} defaultChecked={opts.groups.includes(g)} /> {TYPE_LABEL[g]}
              </label>
            ))}
          </div>
        </fieldset>
        <div><button className="btn">Show what it will copy</button></div>
      </form>

      {sp.from && !plan ? <p className="error">That job was not found.</p> : null}

      {plan && src ? (
        <>
          <h2>What the new job gets from {src.name}</h2>
          <section className="card stack">
            <div className="row">
              <div><strong>{opts.packages ? plan.packages.length : 0}</strong> <span className="muted">bid packages</span></div>
              <div><strong>{opts.packages && opts.invite ? invites : 0}</strong> <span className="muted">sub invites</span></div>
              <div><strong>{opts.schedule ? plan.tasks.length : 0}</strong> <span className="muted">schedule tasks</span></div>
              <div><strong>{money(budgetTotal)}</strong> <span className="muted">starting budget</span></div>
              {sf && budgetTotal ? <div><strong>{money(budgetTotal / sf)}</strong> <span className="muted">per sf</span></div> : null}
              {finish ? <div><strong>{date(finish)}</strong> <span className="muted">schedule finishes</span></div> : null}
            </div>
            {opts.budget && plan.budget.lines.length ? (
              <p className="small muted" style={{ margin: 0 }}>
                {plan.budget.scaled
                  ? `Budget scaled from ${src.square_feet!.toLocaleString()} sf to ${sf.toLocaleString()} sf (× ${plan.budget.factor.toFixed(3)}).`
                  : src.square_feet
                    ? "Type the new job's square feet to scale the budget. Until then it's copied at the past job's amounts."
                    : `${src.name} has no square feet, so the budget is copied at its amounts. Add its square feet to scale it.`}{" "}
                {src.status === "done" ? "From what each category actually cost." : `${src.name} isn't marked Done, so each category uses the larger of its budget and what's been spent so far.`}
              </p>
            ) : null}
          </section>

          <form action={startJobLike} className="card stack">
            <input type="hidden" name="query" value={query.toString()} />
            <input type="hidden" name="from" value={src.id} />
            <input type="hidden" name="square_feet" value={sf || ""} />
            <input type="hidden" name="units" value={units || ""} />
            <input type="hidden" name="start" value={start ?? ""} />
            <input type="hidden" name="bid_due" value={isDate(sp.bid_due) ? sp.bid_due : ""} />
            {opts.packages ? <input type="hidden" name="packages" value="on" /> : null}
            {opts.invite ? <input type="hidden" name="invite" value="on" /> : null}
            {opts.schedule ? <input type="hidden" name="schedule" value="on" /> : null}
            {opts.budget ? <input type="hidden" name="budget" value="on" /> : null}
            {opts.groups.map((g) => <input key={g} type="hidden" name="groups" value={g} />)}
            <div className="row" style={{ alignItems: "flex-end" }}>
              <label style={{ flex: 2 }}>New job name<input name="name" defaultValue={sp.name ?? ""} required placeholder="Hyer Spur Bldg B" /></label>
              <button className="btn primary">Start the new job</button>
            </div>
            <p className="small muted" style={{ margin: 0 }}>Packages start as drafts. Nothing goes to subs until you press Review and send.</p>
          </form>

          {opts.packages ? (
            <>
              <h2>Bid packages</h2>
              <section className="card table-wrap">
                {plan.packages.length === 0 ? (
                  <p className="muted">{src.name} has no bid packages.</p>
                ) : (
                  <table>
                    <thead><tr><th>Package</th><th>Trade</th><th className="right">Checklist items</th><th className="right">Subs invited</th></tr></thead>
                    <tbody>
                      {plan.packages.map((p, i) => (
                        <tr key={i}><td>{p.title}</td><td>{p.trade ?? "—"}</td><td className="right">{p.items}</td><td className="right">{opts.invite ? p.invited : 0}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          ) : null}

          {opts.schedule ? (
            <>
              <h2>Schedule</h2>
              <section className="card table-wrap">
                {plan.tasks.length === 0 ? (
                  <p className="muted">{src.name} has no schedule.</p>
                ) : (
                  <>
                    {!start ? <p className="small muted" style={{ marginTop: 0 }}>No start date, so every task comes in as &quot;Not scheduled yet&quot; with its length. Pick a start date above to lay them out.</p> : null}
                    <table>
                      <thead><tr><th>Task</th><th className="right">Days</th><th>Length from</th><th>Start</th><th>End</th><th>Waits on</th></tr></thead>
                      <tbody>
                        {plan.tasks.map((t) => (
                          <tr key={t.key}>
                            <td>{t.name}</td>
                            <td className="right">{t.planned_days}</td>
                            <td className="small muted">{t.days_from === "actual" ? "Really took" : t.days_from === "planned" ? "Planned" : "Guess (1 day)"}</td>
                            <td>{t.start_date ? date(t.start_date) : <span className="muted">Not scheduled yet</span>}</td>
                            <td>{t.end_date ? date(t.end_date) : "—"}</td>
                            <td className="small">{t.after_key ? plan.tasks.find((x) => x.key === t.after_key)?.name : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </section>
            </>
          ) : null}

          {opts.budget ? (
            <>
              <h2>Starting budget</h2>
              <section className="card table-wrap">
                {plan.budget.lines.length === 0 ? (
                  <p className="muted">No costs in the picked cost types on {src.name}.</p>
                ) : (
                  <table>
                    <thead><tr><th>Category</th><th>Cost type</th><th className="right">{src.name}</th><th className="right">New job</th>{sf ? <th className="right">Per sf</th> : null}</tr></thead>
                    <tbody>
                      {plan.budget.lines.map((l) => (
                        <tr key={l.category}>
                          <td>{l.category}</td>
                          <td className="small muted">{TYPE_LABEL[l.group]}</td>
                          <td className="right">{money(l.past)}</td>
                          <td className="right">{money(l.amount)}</td>
                          {sf ? <td className="right">{money(l.amount / sf)}</td> : null}
                        </tr>
                      ))}
                      <tr>
                        <td><strong>Total</strong></td><td />
                        <td className="right"><strong>{money(pastTotal)}</strong></td>
                        <td className="right"><strong>{money(budgetTotal)}</strong></td>
                        {sf ? <td className="right"><strong>{money(budgetTotal / sf)}</strong></td> : null}
                      </tr>
                    </tbody>
                  </table>
                )}
              </section>
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
