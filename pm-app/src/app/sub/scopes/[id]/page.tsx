import Link from "next/link";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL } from "@/lib/subs";
import { sendBid } from "../../actions";

export const metadata = { title: "Scope of work" };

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
  const { data: scope } = await supabase.from("scopes").select("id, project_id, title, description, bid_due, status").eq("id", id).maybeSingle();
  if (!scope) notFound();
  const [{ data: bid }, { data: jobs }] = await Promise.all([
    supabase.from("sub_bids").select("amount, notes, status, submitted_at").eq("scope_id", id).maybeSingle(),
    supabase.rpc("sub_projects"),
  ]);
  const job = ((jobs as { id: string; name: string; address: string | null }[] | null) ?? []).find((j) => j.id === scope.project_id);
  const canBid = scope.status === "bidding";

  return (
    <>
      <div className="crumbs"><Link href="/sub">My work</Link></div>
      <h1>{scope.title as string}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {job?.name}
        {job?.address ? ` · ${job.address}` : ""}
        {scope.bid_due ? ` · Bids due ${date(scope.bid_due as string)}` : ""}
      </p>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Your price was sent. You can change it until the job is awarded.</p>}
      <PaperworkRule />

      <section className="card">
        <h2 style={{ marginTop: 0 }}>What&apos;s included</h2>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{(scope.description as string) || "Ask us for details."}</p>
      </section>

      {bid && (
        <p>
          Your price: <strong>{money(bid.amount as number)}</strong> · {BID_STATUS_LABEL[bid.status as string]} on{" "}
          {date(bid.submitted_at as string)}
        </p>
      )}

      {canBid ? (
        <form action={sendBid} className="card stack">
          <h2 style={{ margin: 0 }}>{bid ? "Change your price" : "Send your price"}</h2>
          <input type="hidden" name="scope_id" value={id} />
          <div className="form-grid">
            <label>Price, total<input name="amount" inputMode="decimal" required defaultValue={bid ? Number(bid.amount) : ""} /></label>
            <label className="wide">
              Notes, inclusions, exclusions
              <textarea name="notes" defaultValue={(bid?.notes as string) ?? ""} />
            </label>
          </div>
          <div><button className="btn primary">{bid ? "Update price" : "Send price"}</button></div>
        </form>
      ) : (
        <p className="muted">This scope is no longer taking bids.</p>
      )}
    </>
  );
}
