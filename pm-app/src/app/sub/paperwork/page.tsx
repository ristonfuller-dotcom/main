import { date } from "@/lib/format";
import { loadPortal } from "@/lib/sub-portal";
import { CertificateFile } from "@/components/CertificateFile";
import { saveRegistration, sendPaperwork } from "../actions";

export const metadata = { title: "Paperwork" };

const KIND: Record<string, string> = { insurance: "Insurance", workers_comp: "Workers comp", w9: "W-9" };

/** The sub's insurance, workers comp and W-9. Missing or expired = no invoices. */
export default async function SubPaperworkPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string; registered?: string }> }) {
  const { error, saved, registered } = await searchParams;
  const p = await loadPortal();
  const [{ data: mine }, { data: myDocs }] = await Promise.all([
    p.supabase.from("subs").select("insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received, name, legal_name, license_no, license_not_needed").eq("id", p.me.sub_id).maybeSingle(),
    p.supabase.from("documents").select("id, file_name, doc_kind").eq("sub_id", p.me.sub_id).order("created_at", { ascending: false }),
  ]);
  const docs = ((myDocs ?? []) as { id: string; file_name: string; doc_kind: string }[]).filter((d) => d.doc_kind in KIND);
  // What they told us last time; nothing picked until they've answered once.
  const wcPick = mine?.workers_comp_exempt ? "none" : !mine?.workers_comp_expires ? null : docs.some((d) => d.doc_kind === "workers_comp") ? "separate" : "same";
  const expired = (d: unknown) => typeof d === "string" && d < p.today;
  // Good date, but the certificate itself never came in.
  const noFile = (what: string) => p.paper.missing.some((m) => m.startsWith(what) && m.includes("send the file"));
  const rows = [
    {
      what: "Liability insurance",
      ok: !!mine?.insurance_expires && !expired(mine.insurance_expires) && !noFile("Liability insurance"),
      note: mine?.insurance_expires ? `${expired(mine.insurance_expires) ? "Expired" : "Good until"} ${date(mine.insurance_expires as string)}${noFile("Liability insurance") ? ". Send the certificate." : ""}` : "Not on file",
    },
    {
      what: "Workers comp",
      ok: !!mine?.workers_comp_exempt || (!!mine?.workers_comp_expires && !expired(mine.workers_comp_expires) && !noFile("Workers comp")),
      note: mine?.workers_comp_exempt
        ? "Not needed: no employees"
        : mine?.workers_comp_expires
          ? `${expired(mine.workers_comp_expires) ? "Expired" : "Good until"} ${date(mine.workers_comp_expires as string)}${noFile("Workers comp") ? ". Send the certificate." : ""}`
          : "Not on file",
    },
    { what: "W-9", ok: !!mine?.w9_received, note: mine?.w9_received ? "On file" : "Not on file" },
  ];
  return (
    <>
      <h1>Paperwork</h1>
      {error && <p className="error">{error}</p>}
      {registered && <p className="success">Thanks, saved. It goes on your next contract.</p>}
      {saved && (p.paper.blocked && !p.hasWon ? (
        <p className="success">Saved. Before your first invoice we&apos;ll still need: {p.paper.missing.join("; ")}.</p>
      ) : p.paper.blocked ? (
        <p className="error">Saved, but invoices are still locked. Still needed: {p.paper.missing.join("; ")}.</p>
      ) : (
        <p className="success">Thanks, your paperwork is saved. You can send invoices.</p>
      ))}
      <p style={{ marginTop: 0 }}>
        <strong>No paperwork, no invoice.</strong> We can&apos;t take or pay an invoice while your liability insurance, workers comp or W-9 is
        missing or expired.
      </p>
      <ul className="paper-list">
        {rows.map((r) => (
          <li key={r.what} className={r.ok ? "ok" : "bad"}>
            <span className="paper-mark" aria-hidden="true">{r.ok ? "✓" : "✕"}</span>
            <strong>{r.what}</strong>
            <span>{r.note}</span>
          </li>
        ))}
      </ul>

      <form action={sendPaperwork} className="card stack" id="paperwork">
        <h2 style={{ margin: 0 }}>Update it</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Your insurance agent can email you a certificate of insurance (COI). Send that PDF and we fill in the dates for you. A photo works too, but
          you type the dates in. We need the certificate itself, not just the date.
        </p>
        <h3 style={{ margin: 0 }}>1. Liability insurance</h3>
        <div className="form-grid">
          <CertificateFile name="insurance_file" kind="insurance" label="Certificate of insurance (PDF or photo)" />
          <label>Liability insurance good until<input type="date" name="insurance_expires" defaultValue={(mine?.insurance_expires as string) ?? ""} /></label>
        </div>
        <h3 style={{ margin: 0 }}>2. Workers comp</h3>
        <fieldset className="wc-pick stack">
          <legend className="small">Pick the one that fits you. You don&apos;t need a second document unless you pick the last one.</legend>
          <label className="check">
            <input type="radio" name="workers_comp" value="none" defaultChecked={wcPick === "none"} />
            <span><strong>I have no employees.</strong> Nothing else needed. It&apos;s fine if that part of your certificate is blank.</span>
          </label>
          <label className="check">
            <input type="radio" name="workers_comp" value="same" defaultChecked={wcPick === "same"} />
            <span><strong>It&apos;s on the certificate above.</strong> The &quot;Workers Compensation&quot; section has a policy number and dates. If it&apos;s blank, pick another answer.</span>
          </label>
          <label className="check">
            <input type="radio" name="workers_comp" value="separate" defaultChecked={wcPick === "separate"} />
            <span><strong>It&apos;s on a separate certificate.</strong></span>
          </label>
          <div className="form-grid wc-more">
            <CertificateFile className="wc-file" name="workers_comp_file" kind="workers_comp" label="Workers comp certificate (PDF or photo)" />
            <label>Workers comp good until<input type="date" name="workers_comp_expires" defaultValue={(mine?.workers_comp_expires as string) ?? ""} /></label>
          </div>
        </fieldset>
        <h3 style={{ margin: 0 }}>3. W-9</h3>
        <div className="form-grid">
          <label>
            W-9 (PDF or photo)
            {mine?.w9_received ? <span className="small" style={{ fontWeight: 400 }}> We have yours. Send a new one only if it changed.</span> : null}
            <input type="file" name="w9_file" accept="application/pdf,image/jpeg,image/png" />
          </label>
        </div>
        {docs.length > 0 && (
          <div className="small">
            On file:{" "}
            {docs.map((d) => (
              <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 {KIND[d.doc_kind]}: {d.file_name}</a>
            ))}
          </div>
        )}
        <div><button className="btn primary">Save paperwork</button></div>
      </form>

      <form action={saveRegistration} className="card stack" id="registration">
        <h2 style={{ margin: 0 }}>For your contracts</h2>
        <p className="small muted" style={{ margin: 0 }}>We only ask once. This doesn&apos;t hold up your invoices.</p>
        <div className="form-grid">
          <label>Your company&apos;s exact legal name<input name="legal_name" required defaultValue={((mine?.legal_name ?? mine?.name) as string) ?? ""} /></label>
          <label>Alaska contractor registration number<input name="license_no" defaultValue={(mine?.license_no as string) ?? ""} /></label>
          <label className="check wide"><input type="checkbox" name="license_not_needed" defaultChecked={!!mine?.license_not_needed} /> My work doesn&apos;t need a contractor registration</label>
        </div>
        <div><button className="btn primary">Save</button></div>
      </form>
    </>
  );
}
