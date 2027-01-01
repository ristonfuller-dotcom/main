import Link from "next/link";
import { BidForm } from "@/components/BidForm";
import { ScopeSheet } from "@/components/ScopeSheet";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL } from "@/lib/subs";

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
  // Let the office know this sub opened the package.
  await supabase.rpc("sub_open_scope", { p_scope_id: id });
  const [{ data: bid }, { data: jobs }, { data: docs }, { data: items }] = await Promise.all([
    supabase.from("sub_bids").select("id, amount, notes, exclusions, status, submitted_at").eq("scope_id", id).maybeSingle(),
    supabase.rpc("sub_projects"),
    supabase.from("documents").select("id, file_name, scope_id, created_at").eq("project_id", scope.project_id as string).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", id).order("sort"),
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
  // The contract shows up here only once the office has filled it in and sent it.
  const { data: contract } = won
    ? await supabase.from("subcontracts").select("id, sign_required, signed_at").eq("scope_id", id).limit(1).maybeSingle()
    : { data: null };

  return (
    <>
      <div className="crumbs"><Link href="/sub/bids">Bids</Link></div>
      <h1>{scope.title as string}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {job?.name}
        {job?.address ? ` · ${job.address}` : ""}
        {scope.bid_due ? <> · <strong>Bids due {date(scope.bid_due as string)}</strong></> : null}
      </p>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Your bid was sent. You can change it until the job is awarded.</p>}
      {won && (
        <p className="success">
          You got this job.{" "}
          {contract ? (
            <Link href={`/sub/contracts/${contract.id}`}>{contract.sign_required && !contract.signed_at ? "Read and sign your contract" : "Open your contract"}</Link>
          ) : (
            "We're filling in your contract now. We'll email you when it's ready to sign."
          )}
        </p>
      )}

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
        <h2 style={{ marginTop: 0 }}>2. Scope of work</h2>
        <ScopeSheet who="Your work" description={scope.description as string | null} items={(items ?? []) as { label: string; is_alternate: boolean }[]} pdf={`/exports/scope/${id}`} />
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
        <section className="card">
          <h2 style={{ marginTop: 0 }}>3. {bid ? "Change your bid" : "Send your bid"}</h2>
          <BidForm
            key={(bid?.submitted_at as string) ?? "new"}
            scopeId={id}
            bid={bid ? { amount: Number(bid.amount), notes: (bid.notes as string) ?? "", exclusions: (bid.exclusions as string) ?? "" } : null}
          />
        </section>
      ) : (
        !won && <p className="muted">This package is no longer taking bids.</p>
      )}
      <PaperworkRule />
    </>
  );
}
