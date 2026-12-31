import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { PrintButton } from "@/components/PrintButton";
import { date, todayLocal } from "@/lib/format";

export const metadata = { title: "Sub paperwork" };

type Sub = {
  id: string;
  name: string;
  trade: string | null;
  email: string | null;
  phone: string | null;
  insurance_expires: string | null;
  workers_comp_expires: string | null;
  workers_comp_exempt: boolean;
  w9_received: boolean;
};

/** Every sub's insurance, workers comp and W-9, soonest problem first. */
export default async function PaperworkReport({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const { all } = await searchParams;
  const supabase = await createClient();
  const [{ data: subs }, { data: contracts }, { data: docs }] = await Promise.all([
    supabase.from("subs").select("id, name, trade, email, phone, insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received").order("name"),
    supabase.from("subcontracts").select("sub_id"),
    supabase.from("documents").select("id, sub_id, doc_kind, file_name, created_at").in("doc_kind", ["insurance", "workers_comp", "w9"]).order("created_at", { ascending: false }),
  ]);
  const today = todayLocal();
  const in30 = todayLocal(30);
  const working = new Set((contracts ?? []).map((c) => c.sub_id as string));
  const list = ((subs ?? []) as Sub[]).filter((s) => all === "1" || working.has(s.id));
  const latest = (subId: string, kind: string) => (docs ?? []).find((d) => d.sub_id === subId && d.doc_kind === kind) as { id: string; file_name: string } | undefined;

  // A good date with no certificate behind it: the sub can't send invoices until the file is in.
  const noFile = new Map(
    await Promise.all(list.map(async (s) => [s.id, ((await supabase.rpc("sub_certificates_missing", { p_sub_id: s.id })).data ?? []) as string[]] as const)),
  );
  const lacks = (id: string, what: string) => !!noFile.get(id)?.some((m) => m.startsWith(what));

  // 0 = expired or missing, 1 = due within 30 days, 2 = fine
  const level = (d: string | null) => (!d || d < today ? 0 : d <= in30 ? 1 : 2);
  const cell = (d: string | null) => {
    const l = level(d);
    return <span className={`badge ${l === 0 ? "declined" : l === 1 ? "punch_list" : "signed"}`}>{d ? `${l === 0 ? "Expired " : ""}${date(d)}` : "Missing"}</span>;
  };
  const rows = list
    .map((s) => {
      const wcLevel = s.workers_comp_exempt ? 2 : level(s.workers_comp_expires);
      const worst = Math.min(level(s.insurance_expires), wcLevel, s.w9_received ? 2 : 0, noFile.get(s.id)?.length ? 0 : 2);
      const next = [s.insurance_expires, s.workers_comp_exempt ? null : s.workers_comp_expires].filter(Boolean).sort()[0] ?? "";
      return { s, worst, next };
    })
    .sort((a, b) => a.worst - b.worst || a.next.localeCompare(b.next) || a.s.name.localeCompare(b.s.name));
  const problems = rows.filter((r) => r.worst === 0).length;
  const soon = rows.filter((r) => r.worst === 1).length;

  return (
    <>
      <div className="crumbs no-print"><Link href="/subs">Subs</Link></div>
      <div className="page-head">
        <div>
          <h1>Sub paperwork</h1>
          <div className="small muted">
            As of {date(today)}. {problems} with something missing or expired, {soon} due in the next 30 days.
          </div>
        </div>
        <div className="row no-print">
          <Link className="btn" href={all === "1" ? "/subs/paperwork" : "/subs/paperwork?all=1"}>{all === "1" ? "Only subs with contracts" : "Show every sub"}</Link>
          <PrintButton />
        </div>
      </div>
      <p className="small muted no-print">
        <strong>Liability insurance</strong> pays if the sub damages property or hurts someone on your job. <strong>Workers comp</strong> pays
        if one of the sub&apos;s own workers gets hurt; without it, that claim can land on you. A sub with no employees doesn&apos;t
        need workers comp. Subs update their own dates and certificates in their portal.
      </p>
      <section className="card table-wrap">
        {rows.length === 0 ? (
          <p className="muted">No subs with contracts yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Sub</th><th>Liability insurance</th><th>Workers comp</th><th>W-9</th><th className="no-print">Files</th><th>Contact</th></tr>
            </thead>
            <tbody>
              {rows.map(({ s }) => {
                const coi = latest(s.id, "insurance");
                const wc = latest(s.id, "workers_comp");
                const w9 = latest(s.id, "w9");
                return (
                  <tr key={s.id}>
                    <td><Link href={`/subs/${s.id}`}>{s.name}</Link>{s.trade ? <div className="small muted">{s.trade}</div> : null}</td>
                    <td>{cell(s.insurance_expires)}{lacks(s.id, "Liability insurance") ? <div className="small late">No certificate file</div> : null}</td>
                    <td>{s.workers_comp_exempt ? <span className="badge signed">No employees</span> : cell(s.workers_comp_expires)}{lacks(s.id, "Workers comp") ? <div className="small late">No new certificate file</div> : null}</td>
                    <td><span className={`badge ${s.w9_received ? "signed" : "declined"}`}>{s.w9_received ? "On file" : "Missing"}</span></td>
                    <td className="small no-print">
                      {coi ? <div><a href={`/files/${coi.id}`} target="_blank" rel="noopener noreferrer">Certificate</a></div> : null}
                      {wc ? <div><a href={`/files/${wc.id}`} target="_blank" rel="noopener noreferrer">Workers comp certificate</a></div> : null}
                      {w9 ? <div><a href={`/files/${w9.id}`} target="_blank" rel="noopener noreferrer">W-9</a></div> : null}
                    </td>
                    <td className="small">{[s.email, s.phone].filter(Boolean).join(" · ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
