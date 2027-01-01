// "Who owns it": one map per job of every scope item and which awarded sub
// carries it, built from the packages' scopes and the awarded subs' bids. The expensive surprises are the gaps between trades (nobody did the
// fire caulking) and the doubles (two subs were paid for the same blocking),
// not the prices. Pure functions; the page loads the rows.

export type MapPackage = { id: string; title: string; trade: string | null; status: string };
export type MapItem = { id: string; scope_id: string; label: string; is_alternate: boolean };
/** A signed or awarded subcontract on a package: who got the work, and what their bid says it leaves out. */
export type MapAward = { scope_id: string; sub_id: string; sub: string; bid_id: string | null; exclusions?: string | null };
export type MapAnswer = { bid_id: string; item_id: string; answer: "in" | "out" | "price"; amount: number | null };
export type MapOverride = { item_key: string; handled_by: string; note: string | null };

export type ItemState =
  | "owned" // one awarded sub carries it
  | "handled" // the office said who handles it
  | "double" // two or more awarded subs carry it
  | "gap" // on an awarded package, and no awarded sub carries it
  | "extra" // only carried as a separate price: check it was accepted
  | "unanswered" // awarded, but the sub never answered the item
  | "open"; // no package with this item is awarded yet

export type MapRow = {
  key: string;
  label: string;
  /** Per-trade items (permits, materials, cleanup, warranty) are each sub's own; only a sub leaving theirs out matters. */
  perTrade: boolean;
  state: ItemState;
  carriedBy: { sub: string; package: string }[];
  leftOutBy: { sub: string; package: string }[];
  pricedBy: { sub: string; package: string; amount: number | null }[];
  unansweredBy: { sub: string; package: string }[];
  packages: string[];
  handledBy: string | null;
  note: string | null;
};

/** Same item, different wording: "Blocking for cabinets, grab bars" = "blocking for cabinets grab bars". */
export function itemKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9/()]+/g, " ")
    .replace(/\b(and|the|a)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Lines any trade may have for its own work, in the app's own words. */
const PER_TRADE = [
  "permits and inspections for this trade",
  "all materials",
  "cleanup and haul off of your debris",
  "equipment and lifts",
  "one year warranty",
  "permits",
  "warranty",
  "materials",
  "cleanup",
];
const PER_TRADE_KEYS = new Set(PER_TRADE.map(itemKey));
// The office writes these lines its own way ("Get your own permits"), so go by the word too.
const PER_TRADE_WORDS = /\b(permits?|inspections?|warrant(y|ies)|clean ?up|debris|lifts?|your own)\b/;
export const isPerTrade = (label: string) => PER_TRADE_KEYS.has(itemKey(label)) || PER_TRADE_WORDS.test(itemKey(label));

export const STATE_LABEL: Record<ItemState, string> = {
  gap: "Nobody owns it",
  double: "Two subs carry it",
  extra: "Only priced extra",
  unanswered: "Ask the sub",
  open: "Not awarded yet",
  handled: "Handled",
  owned: "Owned",
};
/** Worst first: what to look at before the work starts. */
const ORDER: ItemState[] = ["gap", "double", "extra", "unanswered", "open", "handled", "owned"];

const words = (s: string) => itemKey(s).split(/[\s/()]+/).filter((w) => w.length > 1 && !/^(for|of|to|in|on|at|all|any|by|or|your|our)$/.test(w)).map((w) => w.replace(/(?<=[a-z]{3})s$/, ""));

/** True when what a sub says is left out names this line of the work, word for word. */
export function namesLine(leftOut: string | null | undefined, label: string): boolean {
  const want = words(label);
  if (!want.length) return false;
  return (leftOut ?? "").split(/\n/).some((l) => {
    const has = new Set(words(l));
    return want.every((w) => has.has(w));
  });
}

export function buildScopeMap(input: {
  packages: MapPackage[];
  items: MapItem[];
  awards: MapAward[];
  answers: MapAnswer[];
  overrides: MapOverride[];
}): MapRow[] {
  const pkg = new Map(input.packages.map((p) => [p.id, p]));
  const answer = new Map(input.answers.map((a) => [`${a.bid_id}:${a.item_id}`, a]));
  // Bids no longer answer line by line. Without answers, the price covers the whole
  // scope (the contract says so too), less what the bid itself says is left out.
  const answered = new Set(input.answers.map((a) => a.bid_id));
  const override = new Map(input.overrides.map((o) => [o.item_key, o]));
  const rows = new Map<string, MapRow>();

  for (const it of input.items) {
    if (it.is_alternate) continue;
    const p = pkg.get(it.scope_id);
    if (!p) continue;
    const perTrade = isPerTrade(it.label);
    // Per-trade items are kept apart per package: each sub's own permits.
    const key = perTrade ? `${itemKey(it.label)}@${p.id}` : itemKey(it.label);
    if (!key) continue;
    const row =
      rows.get(key) ??
      ({
        key,
        label: perTrade ? `${it.label} (${p.trade ?? p.title})` : it.label,
        perTrade,
        state: "open",
        carriedBy: [],
        leftOutBy: [],
        pricedBy: [],
        unansweredBy: [],
        packages: [],
        handledBy: null,
        note: null,
      } as MapRow);
    if (!row.packages.includes(p.title)) row.packages.push(p.title);
    for (const aw of input.awards.filter((a) => a.scope_id === it.scope_id)) {
      const who = { sub: aw.sub, package: p.title };
      const a = aw.bid_id ? answer.get(`${aw.bid_id}:${it.id}`) : undefined;
      if (!a && aw.bid_id && !answered.has(aw.bid_id)) (namesLine(aw.exclusions, it.label) ? row.leftOutBy : row.carriedBy).push(who);
      else if (!a) row.unansweredBy.push(who);
      else if (a.answer === "in") row.carriedBy.push(who);
      else if (a.answer === "out") row.leftOutBy.push(who);
      else row.pricedBy.push({ ...who, amount: a.amount });
    }
    rows.set(key, row);
  }

  for (const row of rows.values()) {
    const o = override.get(row.key);
    if (o) {
      row.handledBy = o.handled_by;
      row.note = o.note;
    }
    const awardedHere = row.carriedBy.length + row.leftOutBy.length + row.pricedBy.length + row.unansweredBy.length > 0;
    row.state = o
      ? "handled"
      : row.carriedBy.length >= 2 && !row.perTrade
        ? "double"
        : row.carriedBy.length >= 1
          ? "owned"
          : row.pricedBy.length
            ? "extra"
            : row.leftOutBy.length
              ? "gap"
              : row.unansweredBy.length
                ? "unanswered"
                : awardedHere
                  ? "gap"
                  : "open";
  }

  return [...rows.values()].sort(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || Number(a.perTrade) - Number(b.perTrade) || a.label.localeCompare(b.label),
  );
}

/**
 * Things that often fall between trades. Each shows on the map when no
 * package on the job mentions it, so it can be added to one before bidding.
 */
export const OFTEN_MISSED: { label: string; words: string[]; usually: string }[] = [
  { label: "Fire caulking at penetrations", words: ["fire caulk", "firestop", "fire stop"], usually: "Each trade for its own holes: plumbing, electrical, mechanical" },
  { label: "Fire blocking", words: ["fire block"], usually: "Framing" },
  { label: "Blocking for cabinets, grab bars and TV mounts", words: ["blocking for", "backing"], usually: "Framing" },
  { label: "Temporary power", words: ["temp power", "temporary power"], usually: "Electrical" },
  { label: "Temporary heat and fuel", words: ["temp heat", "temporary heat", "cold-weather", "cold weather", "winter heat"], usually: "Us, or concrete for pours" },
  { label: "Dumpsters", words: ["dumpster"], usually: "Us" },
  { label: "Final grade", words: ["final grade", "finish grade"], usually: "Site work or landscaping" },
  { label: "Gutters and downspouts", words: ["gutter", "downspout"], usually: "Roofing or gutters" },
  { label: "Under-slab insulation", words: ["under-slab", "under slab", "subslab", "sub-slab"], usually: "Concrete" },
  { label: "Vapor barrier", words: ["vapor barrier", "vapour barrier", "poly"], usually: "Insulation" },
  { label: "Utility tap and connection fees", words: ["connection fee", "tap fee", "tap and connection"], usually: "Utilities, or us" },
  { label: "Appliance install", words: ["appliance"], usually: "Cabinets or finish carpentry" },
  { label: "Dryer vents and exhaust caps", words: ["dryer", "exhaust cap", "wall cap"], usually: "Mechanical" },
  { label: "Attic and crawl space access hatches", words: ["access hatch", "attic access", "crawl access", "scuttle"], usually: "Framing" },
  { label: "Heat tape", words: ["heat tape", "heat trace"], usually: "Gutters or electrical" },
  { label: "Survey and staking", words: ["survey", "staking", "stake out"], usually: "Site work" },
  { label: "Snow removal during the build", words: ["snow"], usually: "Us" },
  { label: "Final cleaning", words: ["final clean", "construction clean"], usually: "Cleaning" },
  { label: "Address numbers and mailboxes", words: ["address number", "mailbox"], usually: "Us" },
];

/** The often-missed items that no checklist item and no package on the job mentions. */
export function missingFromJob(texts: string[]): typeof OFTEN_MISSED {
  const all = texts.map((t) => t.toLowerCase());
  return OFTEN_MISSED.filter((m) => !m.words.some((w) => all.some((t) => t.includes(w))));
}
