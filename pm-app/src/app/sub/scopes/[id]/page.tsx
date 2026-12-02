import Link from "next/link";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL } from "@/lib/subs";
import { sendBid } from "../../actions";

export const metadata = { title: "Bid package" };

type Doc = { id: string; file_name: string; scope_id: string | null; created_at: string };

function FileList({ docs }: { docs: Doc[] }) {
  return (
    <ul className="doc-list">
      {docs.map((d) => (
        <li key={d.id}>
          <a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name}</a>
          <span className="muted small"> · added {date(d.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function SubScopePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sent?: string }>;
}) {
  const { id } = await params;
  const { error, sent } = await searchParams;
  const supabase = await createClient();
  const { data: scope } = await supabase.from("scopes").select("id, project_id, title, trade, description, bid_due, status").eq("id", id).maybeSingle();
  if (!scope) notFound();
  const [{ data: bid }, { data: jobs }, { data: docs }] = await Promise.all([
    supabase.from("sub_bids").select("id, amount, notes, exclusions, status, submitted_at").eq("scope_id", id).maybeSingle(),
    supabase.rpc("sub_projects"),
    supabase.from("documents").select("id, file_name, scope_id, created_at").eq("project_id", scope.project_id as string).eq("doc_kind", "bid_doc").order("created_at"),
  ]);
  const { data: myFiles } = bid
    ? await supabase.from("documents").select("id, file_name, scope_id, created_at").eq("sub_bid_id", bid.id as string).eq("doc_kind", "bid").order("created_at")
    : { data: [] };
  const job = ((jobs as { id: string; name: string; address: string | null; square_feet?: number | null }[] | null) ?? []).find((j) => j.id === scope.project_id);
  const all = (docs ?? []) as Doc[];
  const packageDocs = all.filter((d) => d.scope_id === id);
  const jobDocs = all.filter((d) => !d.scope_id);
  const canBid = scope.status === "bidding";
  const won = bid?.status === "awarded";

  return (
    <>
      <div className="crumbs"><Link href="/sub">My work</Link></div>
      <h1>{scope.title as string}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {job?.name}
        {job?.address ? ` · ${job.address}` : ""}
        {scope.bid_due ? <> · <strong>Bids due {date(scope.bid_due as string)}</strong></> : null}
      </p>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Your bid was sent. You can change it until the job is awarded.</p>}
      {won && <p className="success">You got this job. Your contract will show on your home page.</p>}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>1. Look over the plans</h2>
        {packageDocs.length === 0 && jobDocs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No plans have been posted yet. Check back, or call us.</p>
        ) : (
          <>
            {packageDocs.length > 0 && (
              <>
                <h3 style={{ marginBottom: 4 }}>For this package</h3>
                <FileList docs={packageDocs} />
              </>
            )}
            {jobDocs.length > 0 && (
              <>
                <h3 style={{ marginBottom: 4 }}>Plans and specs for the whole job</h3>
                <FileList docs={jobDocs} />
              </>
            )}
            <p className="small muted" style={{ marginBottom: 0 }}>Click a file to open it. You can save or print it from there.</p>
          </>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>2. What&apos;s included</h2>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{(scope.description as string) || "Everything for this trade shown on the plans. Call us with questions."}</p>
      </section>

      {bid && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Your bid</h2>
          <p style={{ margin: 0 }}>
            <strong>{money(bid.amount as number)}</strong> · {BID_STATUS_LABEL[bid.status as string]} on {date(bid.submitted_at as string)}
          </p>
          {myFiles && myFiles.length > 0 && <FileList docs={myFiles as Doc[]} />}
        </section>
      )}

      {canBid ? (
        <form action={sendBid} className="card stack">
          <h2 style={{ margin: 0 }}>3. {bid ? "Change your bid" : "Send your bid"}</h2>
          <input type="hidden" name="scope_id" value={id} />
          <div className="form-grid">
            <label>
              Total price
              <input name="amount" inputMode="decimal" placeholder="$" required defaultValue={bid ? Number(bid.amount) : ""} />
            </label>
            <label>
              Your bid as a PDF (optional)
              <input type="file" name="file" accept="application/pdf,image/*" />
            </label>
            <label className="wide">
              Breakdown and notes (optional)
              <textarea name="notes" placeholder="What your price covers, any breakdown you want to show" defaultValue={(bid?.notes as string) ?? ""} />
            </label>
            <label className="wide">
              Not included (exclusions)
              <textarea name="exclusions" placeholder="Anything you're leaving out" defaultValue={(bid?.exclusions as string) ?? ""} />
            </label>
          </div>
          <div><button className="btn primary">{bid ? "Update my bid" : "Send my bid"}</button></div>
        </form>
      ) : (
        !won && <p className="muted">This package is no longer taking bids.</p>
      )}
      <PaperworkRule />
    </>
  );
}
