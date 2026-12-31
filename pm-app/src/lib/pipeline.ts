// One row per trade on a job, from bid to paid, with the next thing to do.
import { comparable } from "./bid-changes";
import { round2 } from "./estimate-math";
import { ledger, type LedgerInvoice } from "./subs";

export type PipeScope = { id: string; title: string; trade: string | null; status: string; reprice_no?: number };
export type PipeBid = { scope_id: string; amount: number | string; status: string; change_no?: number };
export type PipeContract = {
  id: string;
  scope_id: string | null;
  sub_id: string;
  title: string;
  amount: number | string;
  /** Left out (undefined) by callers that don't know: then the contract counts as sent and signed. */
  sent_at?: string | null;
  signed_at?: string | null;
  sign_required?: boolean | null;
};
export type PipeInvoice = LedgerInvoice & {
  subcontract_id: string;
  status: string;
  /** Approved but the pay checklist holds it (waiver, paperwork or contract missing). */
  held?: boolean;
};

export type Tone = "todo" | "go" | "done" | "";
export type PipeRow = {
  key: string;
  trade: string;
  href: string;
  stage: string;
  tone: Tone;
  next: { label: string; href: string } | null;
  who: string | null;
  price: number | null;
  priceNote: string;
  billed: number;
  paid: number;
  left: number | null;
};

export function jobPipeline(
  jobId: string,
  scopes: PipeScope[],
  bids: PipeBid[],
  invitedCount: Map<string, number>,
  contracts: PipeContract[],
  invoices: PipeInvoice[],
  subName: Map<string, string>,
): PipeRow[] {
  const bidsFor = (id: string) => bids.filter((b) => b.scope_id === id && b.status !== "withdrawn");
  const pkg = (id: string) => `/projects/${jobId}/scopes/${id}`;
  const bills = `/bills?job=${jobId}`;

  const contractRow = (c: PipeContract, trade: string, href: string): PipeRow => {
    const inv = invoices.filter((i) => i.subcontract_id === c.id);
    const l = ledger([{ amount: Number(c.amount) }], inv);
    const waiting = inv.some((i) => i.status === "submitted");
    const toPay = inv.some((i) => i.status === "approved" && !i.held);
    const held = inv.some((i) => i.status === "approved" && i.held);
    let stage = "Awarded, no bills yet";
    let tone: Tone = "go";
    let next: PipeRow["next"] = null;
    if (waiting) {
      stage = "Invoice to approve";
      tone = "todo";
      next = { label: "Approve", href: `${bills}#approve` };
    } else if (toPay) {
      stage = "Approved, to pay";
      tone = "todo";
      next = { label: "Pay", href: `${bills}#pay` };
    } else if (held) {
      stage = "Approved, waiting on sub";
      tone = "go";
      next = { label: "What's missing", href: `${bills}#pay` };
    } else if (c.sent_at === null && l.billed === 0) {
      stage = "Contract not sent";
      tone = "todo";
      next = { label: "Send contract", href: `/projects/${jobId}/contracts/${c.id}` };
    } else if (c.signed_at === null && c.sign_required !== false && l.billed === 0) {
      stage = "Waiting for sub to sign";
      next = null;
    } else if (l.billed > 0 && l.remaining <= 0 && l.paid >= l.approved) {
      stage = "Paid in full";
      tone = "done";
    } else if (l.billed > 0) {
      stage = `Working, ${l.contract ? Math.round((l.billed / l.contract) * 100) : 0}% billed`;
    }
    return {
      key: c.id,
      trade,
      href,
      stage,
      tone,
      next,
      who: subName.get(c.sub_id) ?? null,
      price: Number(c.amount),
      priceNote: "contract",
      billed: l.billed,
      paid: l.paid,
      left: l.remaining,
    };
  };

  const rows: PipeRow[] = [];
  for (const s of scopes) {
    const name = s.title;
    const own = contracts.filter((c) => c.scope_id === s.id);
    if (own.length) {
      for (const c of own) rows.push(contractRow(c, name, pkg(s.id)));
      continue;
    }
    const b = bidsFor(s.id);
    // Prices from before a plan change don't count once there's a newer one.
    const low = b.length ? Math.min(...comparable(b, s.reprice_no).map((x) => Number(x.amount))) : null;
    const base = { key: s.id, trade: name, href: pkg(s.id), who: null, billed: 0, paid: 0, left: null, price: low, priceNote: low !== null ? "low bid" : "" };
    const invited = invitedCount.get(s.id) ?? 0;
    if (s.status === "draft") {
      rows.push({ ...base, stage: "Draft, not sent", tone: "todo", next: { label: "Fill out and send", href: pkg(s.id) } });
    } else if (s.status === "bidding" && !invited) {
      rows.push({ ...base, stage: "Nobody invited", tone: "todo", next: { label: "Invite subs", href: pkg(s.id) } });
    } else if (s.status === "bidding" && b.length === 0) {
      rows.push({ ...base, stage: `Waiting on bids (${invited} invited)`, tone: "go", next: null });
    } else if (s.status === "bidding") {
      rows.push({ ...base, stage: `${b.length} bid${b.length === 1 ? "" : "s"} in`, tone: "todo", next: { label: "Pick a bid", href: pkg(s.id) } });
    } else {
      rows.push({ ...base, stage: s.status === "awarded" ? "Awarded" : "Closed", tone: "", next: null });
    }
  }
  for (const c of contracts.filter((x) => !x.scope_id || !scopes.some((s) => s.id === x.scope_id))) {
    rows.push(contractRow(c, c.title, `/projects/${jobId}/scopes`));
  }
  return rows;
}

export function pipelineTotals(rows: PipeRow[]) {
  const sum = (f: (r: PipeRow) => number) => round2(rows.reduce((s, r) => s + f(r), 0));
  return {
    price: sum((r) => r.price ?? 0),
    billed: sum((r) => r.billed),
    paid: sum((r) => r.paid),
    left: sum((r) => r.left ?? 0),
    todo: rows.filter((r) => r.tone === "todo").length,
  };
}
