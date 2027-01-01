// Sub scorecard: how each sub has done for us, worked out from what's already
// in the app (bid invites, bids, contracts, change orders, invoices, the
// schedule and their paperwork). Nothing extra to type in.
//
// The grade only uses the parts a sub has history for. Each part is a plain
// 0-100 score with the reason next to it, so the grade is never a mystery.
import { round2 } from "./estimate-math";
import { pendingExtra } from "./subs";
import { TRADES, tradeMatches } from "./trades";

// ---- input rows (what the pages and the connector load) --------------------

export type SCSub = {
  id: string;
  name: string;
  trade: string | null;
  insurance_expires?: string | null;
  workers_comp_expires?: string | null;
  workers_comp_exempt?: boolean | null;
  w9_received?: boolean | null;
};
export type SCScope = { id: string; project_id: string; title: string; trade: string | null; status: string; bid_due: string | null };
export type SCInvite = { scope_id: string; sub_id: string; sent_at: string | null; viewed_at: string | null; response: string | null };
export type SCBid = { id: string; scope_id: string; sub_id: string; amount: number | string; status: string; submitted_at: string };
export type SCContract = { id: string; sub_id: string; scope_id: string | null; project_id: string; title: string; amount: number | string };
export type SCChangeOrder = { subcontract_id: string | null; sub_change: number | string; status: string };
export type SCInvoice = { subcontract_id: string; sub_id: string; amount: number | string; status: string; is_retainage_release?: boolean | null; extra_amount?: number | string | null };
export type SCTask = {
  sub_id: string | null;
  project_id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  baseline_end: string | null;
  actual_finish: string | null;
  status: string;
};

export type ScorecardData = {
  subs: SCSub[];
  scopes: SCScope[];
  invites: SCInvite[];
  bids: SCBid[];
  contracts: SCContract[];
  changeOrders: SCChangeOrder[];
  invoices: SCInvoice[];
  tasks: SCTask[];
};

// ---- output ----------------------------------------------------------------

export type Part = { key: "shows_up" | "price" | "holds_price" | "on_time" | "paperwork"; label: string; score: number; why: string };

export type ContractResult = {
  id: string;
  project_id: string;
  scope_id: string | null;
  title: string;
  /** The bid we awarded (or the contract's first amount when there was no bid in the app). */
  bid: number;
  /** Contract today: the bid plus approved change orders. */
  current: number;
  changeOrders: number;
  changeOrderTotal: number;
  billed: number;
  /** Billed past the contract. */
  over: number;
};

export type Scorecard = {
  sub: SCSub;
  /** Trade they're listed under on the ranked list. */
  trade: string;
  // Bidding
  invited: number;
  opened: number;
  bids: number;
  saidNo: number;
  /** Invited, package is closed or past due, and they never sent a price. */
  ghosted: number;
  /** Invites still open (package taking bids, not past due, no answer yet). */
  openInvites: number;
  /** Share of decided invites they sent a price on (null with none decided). */
  bidRate: number | null;
  /** Median days from invite to bid. */
  daysToBid: number | null;
  // Winning and price
  /** Bids on packages that have been awarded to someone. */
  decidedBids: number;
  wins: number;
  winRate: number | null;
  /** Packages with 2+ bids that this sub bid on. */
  compared: number;
  lowest: number;
  /** Average % above the lowest bid, on packages with 2+ bids (0 = they were low). */
  vsLow: number | null;
  // Contracts
  contracts: ContractResult[];
  bidTotal: number;
  currentTotal: number;
  changeOrders: number;
  changeOrderTotal: number;
  /** (contract today - bid) / bid, all contracts together. */
  growth: number | null;
  billed: number;
  billedOver: number;
  invoices: number;
  rejectedInvoices: number;
  // Schedule
  finishedTasks: number;
  onTime: number;
  /** Average days late on finished tasks (early counts as 0). */
  avgDaysLate: number | null;
  /** Open tasks already past their end date. */
  lateNow: number;
  // Paperwork
  paperwork: "good" | "expiring" | "missing";
  paperworkIssues: string[];
  // Grade
  parts: Part[];
  /** 0-100, or null when there isn't enough history yet. */
  score: number | null;
  grade: "A" | "B" | "C" | "D" | "F" | null;
};

// ---- helpers ---------------------------------------------------------------

const DAY = 86_400_000;
const n = (v: number | string | null | undefined) => Number(v ?? 0);
const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
const pctText = (f: number) => `${Math.round(f * 100)}%`;

function median(list: number[]): number | null {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b.length === 10 ? `${b}T12:00:00Z` : b) - Date.parse(a.length === 10 ? `${a}T12:00:00Z` : a)) / DAY);
}

/** The trade a sub is ranked under: the standard trade name when it matches one, else what was typed. */
export function tradeGroup(subTrade: string | null | undefined): string {
  const t = (subTrade ?? "").trim();
  if (!t) return "No trade set";
  const std = TRADES.find((x) => tradeMatches(t, x.trade));
  return std ? std.trade : t;
}

export function letter(score: number | null): Scorecard["grade"] {
  if (score == null) return null;
  return score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "F";
}

/** How much each part counts toward the grade. */
export const WEIGHTS: Record<Part["key"], number> = { shows_up: 20, price: 20, holds_price: 25, on_time: 25, paperwork: 10 };

// ---- the math --------------------------------------------------------------

export function paperworkStatus(s: SCSub, today: string, soon: string): { status: Scorecard["paperwork"]; issues: string[] } {
  const issues: string[] = [];
  let expiring = false;
  const check = (label: string, d: string | null | undefined) => {
    if (!d) issues.push(`${label} not on file`);
    else if (d < today) issues.push(`${label} expired`);
    else if (d <= soon) {
      expiring = true;
      issues.push(`${label} expires soon`);
    }
  };
  check("Insurance", s.insurance_expires);
  if (!s.workers_comp_exempt) check("Workers comp", s.workers_comp_expires);
  if (!s.w9_received) issues.push("No W-9");
  const missing = issues.some((i) => !i.endsWith("soon"));
  return { status: missing ? "missing" : expiring ? "expiring" : "good", issues };
}

/**
 * Work out every sub's scorecard. `today` and `soon` (today + 30 days) are
 * Alaska dates, YYYY-MM-DD.
 */
export function scorecards(d: ScorecardData, today: string, soon: string): Scorecard[] {
  const scopeById = new Map(d.scopes.map((s) => [s.id, s]));
  const bidsByScope = new Map<string, SCBid[]>();
  for (const b of d.bids) {
    if (b.status === "withdrawn") continue;
    bidsByScope.set(b.scope_id, [...(bidsByScope.get(b.scope_id) ?? []), b]);
  }
  const awardedScope = (scopeId: string) => {
    const s = scopeById.get(scopeId);
    return !!s && (s.status === "awarded" || s.status === "closed" || (bidsByScope.get(scopeId) ?? []).some((b) => b.status === "awarded"));
  };
  const cosByContract = new Map<string, SCChangeOrder[]>();
  for (const c of d.changeOrders) {
    if (c.status !== "approved" || !c.subcontract_id || n(c.sub_change) === 0) continue;
    cosByContract.set(c.subcontract_id, [...(cosByContract.get(c.subcontract_id) ?? []), c]);
  }

  return d.subs.map((sub) => {
    // --- bidding: invites and answers
    const myInvites = d.invites.filter((i) => i.sub_id === sub.id && i.sent_at);
    const myBids = d.bids.filter((b) => b.sub_id === sub.id && b.status !== "withdrawn");
    const bidScopes = new Set(myBids.map((b) => b.scope_id));
    let saidNo = 0;
    let ghosted = 0;
    let openInvites = 0;
    const speeds: number[] = [];
    for (const inv of myInvites) {
      const bid = myBids.find((b) => b.scope_id === inv.scope_id);
      if (bid) {
        const days = daysBetween(inv.sent_at!, bid.submitted_at);
        if (days >= 0) speeds.push(days);
        continue;
      }
      const pulled = d.bids.some((b) => b.sub_id === sub.id && b.scope_id === inv.scope_id && b.status === "withdrawn");
      if (inv.response === "wont_bid" || pulled) {
        saidNo++;
        continue;
      }
      const s = scopeById.get(inv.scope_id);
      const over = !s || s.status === "awarded" || s.status === "closed" || (s.bid_due != null && s.bid_due < today);
      if (over) ghosted++;
      else openInvites++;
    }
    const bidsOnInvites = myInvites.filter((i) => bidScopes.has(i.scope_id)).length;
    const decidedInvites = bidsOnInvites + saidNo + ghosted;
    // Bids sent without an invite in the app (entered by hand) still count as bids.
    const bidRate = decidedInvites ? bidsOnInvites / decidedInvites : null;

    // --- winning and price
    const decided = myBids.filter((b) => awardedScope(b.scope_id));
    const wins = myBids.filter((b) => b.status === "awarded").length;
    let compared = 0;
    let lowest = 0;
    const vs: number[] = [];
    for (const b of myBids) {
      const all = bidsByScope.get(b.scope_id) ?? [];
      if (all.length < 2) continue;
      const low = Math.min(...all.map((x) => n(x.amount)));
      compared++;
      if (n(b.amount) <= low) lowest++;
      if (low > 0) vs.push(n(b.amount) / low - 1);
    }
    const vsLow = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;

    // --- contracts, change orders, billing
    const contracts: ContractResult[] = d.contracts
      .filter((c) => c.sub_id === sub.id)
      .map((c) => {
        const cos = cosByContract.get(c.id) ?? [];
        const coTotal = round2(cos.reduce((s, x) => s + n(x.sub_change), 0));
        const current = n(c.amount);
        const awardedBid = c.scope_id ? myBids.find((b) => b.scope_id === c.scope_id && b.status === "awarded") : undefined;
        // Approved change orders are already added into the contract amount.
        const bid = awardedBid ? n(awardedBid.amount) : round2(current - coTotal);
        const billed = round2(
          d.invoices
            .filter((i) => i.subcontract_id === c.id && i.status !== "rejected" && !i.is_retainage_release)
            .reduce((s, i) => s + n(i.amount) - pendingExtra(i), 0),
        );
        return { id: c.id, project_id: c.project_id, scope_id: c.scope_id, title: c.title, bid, current, changeOrders: cos.length, changeOrderTotal: coTotal, billed, over: round2(Math.max(0, billed - current)) };
      });
    const { bidTotal, finalTotal, growth } = growthOf(contracts);
    const myInv = d.invoices.filter((i) => i.sub_id === sub.id && !i.is_retainage_release);

    // --- schedule
    const myTasks = d.tasks.filter((t) => t.sub_id === sub.id);
    const finished = myTasks.filter((t) => t.status === "done" && t.actual_finish && (t.baseline_end ?? t.end_date));
    const late = finished.map((t) => Math.max(0, daysBetween((t.baseline_end ?? t.end_date)!, t.actual_finish!)));
    const onTime = late.filter((x) => x === 0).length;
    const lateNow = myTasks.filter((t) => t.status !== "done" && t.end_date && t.end_date < today).length;

    // --- paperwork
    const pw = paperworkStatus(sub, today, soon);

    // --- the grade, from the parts that have history
    const parts: Part[] = [];
    if (decidedInvites >= 2) {
      const speed = median(speeds);
      parts.push({
        key: "shows_up",
        label: "Shows up",
        // A "no thanks" counts half: better than silence, but no price.
        score: clamp(((bidsOnInvites + saidNo * 0.5) / decidedInvites) * 100),
        why: `Sent a price on ${bidsOnInvites} of ${decidedInvites} invites${saidNo ? `, said no to ${saidNo}` : ""}${ghosted ? `, no price on ${ghosted}` : ""}${speed != null ? `, usually in ${Math.round(speed)} day${Math.round(speed) === 1 ? "" : "s"}` : ""}.`,
      });
    }
    if (vsLow != null && compared >= 1) {
      // Low bid = 100. Every 1% above the low bid takes 5 points off (20% over = 0).
      parts.push({
        key: "price",
        label: "Price",
        score: clamp(100 - vsLow * 500),
        why: `Low bid on ${lowest} of ${compared} package${compared === 1 ? "" : "s"} with other bids; on average ${vsLow <= 0.0005 ? "right at" : `${pctText(vsLow)} above`} the low bid.`,
      });
    }
    if (growth != null) {
      // Kept to the bid = 100. Every 1% of growth takes 4 points off (25% over = 0). Coming in under is 100.
      // Change orders count even when we asked for the extra work: the app can't tell who caused one.
      const coCount = contracts.reduce((s, c) => s + c.changeOrders, 0);
      parts.push({
        key: "holds_price",
        label: "Holds price",
        score: clamp(100 - Math.max(0, growth) * 400),
        why: `Bid ${round2(bidTotal).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })}, now ${finalTotal.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} (${growth >= 0 ? "+" : ""}${pctText(growth)}) with ${coCount} change order${coCount === 1 ? "" : "s"}.`,
      });
    }
    if (finished.length) {
      const avg = late.reduce((a, b) => a + b, 0) / late.length;
      // Each finished task: on time = full credit, then 5 points off per day late (20 days late = none).
      parts.push({
        key: "on_time",
        label: "On time",
        score: clamp((late.reduce((sum, d) => sum + Math.max(0, 1 - d / 20), 0) / late.length) * 100),
        why: `Finished ${onTime} of ${finished.length} task${finished.length === 1 ? "" : "s"} by the original end date${avg >= 0.5 ? `, ${Math.round(avg)} day${Math.round(avg) === 1 ? "" : "s"} late on average` : ""}.`,
      });
    }
    parts.push({
      key: "paperwork",
      label: "Paperwork",
      score: pw.status === "good" ? 100 : pw.status === "expiring" ? 70 : 0,
      why: pw.issues.length ? pw.issues.join(", ") + "." : "Insurance, workers comp and W-9 all good.",
    });
    // Needs history in at least two parts besides paperwork to get a grade.
    const graded = parts.filter((p) => p.key !== "paperwork").length >= 2;
    const weight = parts.reduce((s, p) => s + WEIGHTS[p.key], 0);
    const score = graded ? Math.round(parts.reduce((s, p) => s + p.score * WEIGHTS[p.key], 0) / weight) : null;

    return {
      sub,
      trade: tradeGroup(sub.trade),
      invited: myInvites.length,
      opened: myInvites.filter((i) => i.viewed_at).length,
      bids: myBids.length,
      saidNo,
      ghosted,
      openInvites,
      bidRate,
      daysToBid: median(speeds),
      decidedBids: decided.length,
      wins,
      winRate: decided.length ? wins / decided.length : null,
      compared,
      lowest,
      vsLow,
      contracts,
      bidTotal,
      currentTotal: round2(contracts.reduce((s, c) => s + c.current, 0)),
      changeOrders: contracts.reduce((s, c) => s + c.changeOrders, 0),
      changeOrderTotal: round2(contracts.reduce((s, c) => s + c.changeOrderTotal, 0)),
      growth,
      billed: round2(contracts.reduce((s, c) => s + c.billed, 0)),
      billedOver: round2(contracts.reduce((s, c) => s + c.over, 0)),
      invoices: myInv.length,
      rejectedInvoices: myInv.filter((i) => i.status === "rejected").length,
      finishedTasks: finished.length,
      onTime,
      avgDaysLate: late.length ? late.reduce((a, b) => a + b, 0) / late.length : null,
      lateNow,
      paperwork: pw.status,
      paperworkIssues: pw.issues,
      parts,
      score,
      grade: letter(score),
    };
  });
}

/**
 * Final cost vs bid over some contracts. The final cost is the contract today
 * (bid plus approved change orders), or what they billed if that's more.
 */
export function growthOf(contracts: Pick<ContractResult, "bid" | "current" | "billed">[]): { bidTotal: number; finalTotal: number; growth: number | null } {
  // Contracts with no price (time and materials, $0 placeholders) can't be compared to a bid.
  const priced = contracts.filter((c) => c.bid > 0);
  const bidTotal = round2(priced.reduce((s, c) => s + c.bid, 0));
  const finalTotal = round2(priced.reduce((s, c) => s + Math.max(c.current, c.billed), 0));
  return { bidTotal, finalTotal, growth: bidTotal > 0 ? finalTotal / bidTotal - 1 : null };
}

/** Best first: graded subs by score, then the rest by how much they've bid and won. */
export function rank(list: Scorecard[]): Scorecard[] {
  return [...list].sort(
    (a, b) =>
      (b.score ?? -1) - (a.score ?? -1) ||
      b.wins - a.wins ||
      b.bids - a.bids ||
      a.sub.name.localeCompare(b.sub.name),
  );
}

export type TradeBench = { trade: string; subs: Scorecard[]; activeBidders: number; warning: string | null };

/**
 * The ranked list: one group per trade, best sub first. Warns when a trade has
 * too few subs to get real competition (fewer than 3 who have ever bid).
 */
export function benchByTrade(list: Scorecard[]): { trades: TradeBench[]; noSubs: string[] } {
  const groups = new Map<string, Scorecard[]>();
  for (const s of list) groups.set(s.trade, [...(groups.get(s.trade) ?? []), s]);
  const order = (t: string) => {
    const i = TRADES.findIndex((x) => x.trade === t);
    return t === "No trade set" ? 999 : i < 0 ? 500 : i;
  };
  const trades = [...groups.entries()]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
    .map(([trade, subs]) => {
      const activeBidders = subs.filter((s) => s.bids > 0).length;
      const warning =
        trade === "No trade set"
          ? "Set a trade on these subs so they show up when you invite by trade."
          : subs.length < 3
            ? `Only ${subs.length} ${trade} sub${subs.length === 1 ? "" : "s"}. Add more to get real competition on bids.`
            : activeBidders < 3 && subs.some((s) => s.invited > 0)
              ? `Only ${activeBidders} of ${subs.length} have ever sent a price. Find a few more who actually bid.`
              : null;
      return { trade, subs: rank(subs), activeBidders, warning };
    });
  const noSubs = TRADES.map((t) => t.trade).filter((t) => !groups.has(t));
  return { trades, noSubs };
}

/** One short line for the invite list on a bid package. */
export function inviteHint(s: Scorecard): string {
  const bits: string[] = [];
  if (s.grade) bits.push(`Grade ${s.grade}`);
  if (s.invited) bits.push(`bid ${Math.min(s.bids, s.invited)} of ${s.invited}`);
  else if (s.bids) bits.push(`${s.bids} bid${s.bids === 1 ? "" : "s"}`);
  if (s.wins) bits.push(`won ${s.wins}`);
  if (s.ghosted >= 2 && s.bidRate != null && s.bidRate < 0.5) bits.push("often doesn't bid");
  if (s.paperwork === "missing") bits.push("paperwork missing");
  return bits.join(" · ");
}

// ---- loading (pages) -------------------------------------------------------

type Q = { data: unknown[] | null };
type DB = { from: (t: string) => { select: (cols: string) => PromiseLike<Q> } };

/** Load everything the scorecard needs, as the signed-in staff member. */
export async function loadScorecardData(supabase: unknown): Promise<ScorecardData> {
  const db = supabase as DB;
  const get = async <T>(table: string, cols: string) => ((await db.from(table).select(cols)).data ?? []) as T[];
  const [subs, scopes, invites, bids, contracts, changeOrders, invoices, tasks] = await Promise.all([
    get<SCSub>("subs", "id, name, trade, insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received"),
    get<SCScope>("scopes", "id, project_id, title, trade, status, bid_due"),
    get<SCInvite>("scope_invites", "scope_id, sub_id, sent_at, viewed_at, response"),
    get<SCBid>("sub_bids", "id, scope_id, sub_id, amount, status, submitted_at"),
    get<SCContract>("subcontracts", "id, sub_id, scope_id, project_id, title, amount"),
    get<SCChangeOrder>("change_orders", "subcontract_id, sub_change, status"),
    get<SCInvoice>("sub_invoices", "subcontract_id, sub_id, amount, status, is_retainage_release, extra_amount"),
    get<SCTask>("schedule_tasks", "sub_id, project_id, name, start_date, end_date, baseline_end, actual_finish, status"),
  ]);
  return { subs, scopes, invites, bids, contracts, changeOrders, invoices, tasks };
}
