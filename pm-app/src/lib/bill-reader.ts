// Reads a sub's typed invoice and works out how much of it is each trade's, so
// nobody types it. No AI: it needs real text, and lines that add up to the
// invoice's own total to the cent. Nothing is guessed quietly: whatever isn't
// certain goes in `check`, which the office sees on the bill.
import "server-only";
import { money } from "./format";
import { round2 as cents } from "./estimate-math";
import { shareOut, type SplitNote, type SplitPart, type TradeLeft } from "./bill-split";
import { categoryFor, tradesNamed } from "./qbo-trades";
import { lines, pdfPages, type Piece } from "./pdf-text";

export type BillItem = { name: string; detail: string; amount: number };
/** due = this bill. total = every line on it, which can be the whole job when earlier bills were paid. */
export type BillReading = { items: BillItem[]; total: number; due: number };

const MONEY = /^\(?-?\$? ?-?(\d{1,3}(,\d{3})+|\d+)\.\d{2}\)?$/;
const value = (s: string) => Number(s.replace(/[^\d.]/g, "")) * (/^\(|-/.test(s) ? -1 : 1);
const hasWord = (s: string) => /[a-z]{2}/i.test(s);

const DUE = /^((amount|balance|total) (now )?due|(amount|balance) owed|please pay|due now)$/;
const TOTAL = /^((job|invoice|grand|contract|project) )?total( (job )?(price|amount))?$/;
const SUBTOTAL = /^sub ?-?total$/;
const MONEY_LABEL = /\b(tax|discount|payments?|paid|deposit|credit|retainage|retention|balance)\b/;
/** Fine print under a line: it names trades that aren't on the bill. */
const FINE_PRINT = /^\W*(exclu|exlu|thank you|terms|warranty|note\b|payment terms)/i;

/** The invoice on these pages, or null when its lines don't add up to its total. */
export function readBillPages(pages: Piece[][]): BillReading | null {
  const items: BillItem[] = [];
  const found = { due: new Set<number>(), total: new Set<number>(), subtotal: new Set<number>() };
  const rows = pages.map(lines);
  // The sub's name and address, printed on every page, isn't part of a line.
  const key = (r: Piece[]) => `${Math.round(r[0].y)} ${r[0].text}`;
  const seen = new Map<string, number>();
  rows.forEach((page) => page.forEach((r) => seen.set(key(r), (seen.get(key(r)) ?? 0) + 1)));

  let current: BillItem | null = null;
  let finePrint = false;
  for (const page of rows) {
    const right = Math.max(...page.flat().map((p) => p.x + p.w), 0);
    for (const row of page) {
      if (seen.get(key(row))! > 1) continue;
      const last = row[row.length - 1];
      const words = row.slice(0, -1).filter((p) => hasWord(p.text));
      if (words.length && MONEY.test(last.text.trim()) && last.x + last.w > right * 0.75) {
        const amount = value(last.text.trim());
        const label = words[words.length - 1].text.toLowerCase().replace(/[:.\s]+$/, "").trim();
        const kind = DUE.test(label) ? "due" : TOTAL.test(label) ? "total" : SUBTOTAL.test(label) ? "subtotal" : null;
        if (kind) found[kind].add(amount);
        if (kind || MONEY_LABEL.test(label)) {
          current = null;
          continue;
        }
        current = { name: words[0].text.replace(/^[\s\-–•*]+/, "").trim(), detail: words.slice(1).map((p) => p.text).join(" "), amount };
        items.push(current);
        finePrint = false;
      } else if (current) {
        const text = row.map((p) => p.text).join(" ").trim();
        finePrint ||= FINE_PRINT.test(text);
        if (!finePrint) current.detail += `\n${text}`;
      }
    }
  }

  // A total printed twice has to be the same both times.
  if (found.due.size > 1 || found.total.size > 1 || found.subtotal.size > 1) return null;
  const [subtotal] = found.subtotal;
  const total = [...found.total][0] ?? subtotal ?? [...found.due][0];
  if (!(total > 0)) return null;
  // The lines run from the first one to where they add up. What's printed after that (past payments) isn't part of it.
  let sum = 0;
  const end = items.findIndex((i) => {
    sum = cents(sum + i.amount);
    return sum === (subtotal ?? total);
  });
  if (end < 0) return null;
  // Lines with no price yet, right after the last priced one, are still part of it.
  let stop = end + 1;
  while (items[stop]?.amount === 0) stop++;
  const kept = items.slice(0, stop);
  return { items: kept, total, due: [...found.due][0] ?? total };
}

/** Reads the PDF. Null when it's a scan, a photo, damaged, or doesn't add up. */
export async function readBill(bytes: Uint8Array): Promise<BillReading | null> {
  try {
    const pages: Piece[][] = [];
    for await (const p of pdfPages(bytes)) pages.push(p);
    return readBillPages(pages);
  } catch {
    return null;
  }
}

/** What subs write on a line without naming the trade itself. */
const LINE_WORDS: [string, RegExp][] = [
  ["Plumbing", /toilet|lavator|faucet|\bsinks?\b|shower|\btubs?\b|spigot|hose bib|water (heater|supply|lines?|pip)|gas (lines?|pip)|\bpex\b|floor drain|wash(ing|er)? ?(machine|hook)/],
  ["Mechanical", /(?<!temp )(?<!temporary )\bheat\b|boiler|furnace|\bvents?\b|\bducts?\b|ductwork|radiant|thermostat|in-?floor/],
  ["Well and water", /pump ?house|well pump/],
  ["Siding", /soffit|fascia/],
  ["Insulation", /vapou?r barrier|spray foam/],
  ["Flooring", /\blvp\b|vinyl plank/],
  ["Finish carpentry", /baseboard|closet|shelving|bi-?fold|bypass door|\bcasing\b/],
];
const lineTrades = (text: string): string[] => {
  const t = text.toLowerCase().replace(/window (blinds?|coverings?|trim)/g, "");
  return [...new Set([...tradesNamed(t), ...LINE_WORDS.filter(([, re]) => re.test(t)).map(([name]) => name)])];
};

const CHANGE = /\bchange|\bextras?\b|\badditional\b|\badd-?on|\bco ?#? ?\d/i;
const NO_PRICE_YET = /pending|\btbd\b|to be determined|time (and|&) materials?/i;
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]);

type Bill = {
  amount: number;
  /** The invoice, when it could be read. */
  reading: BillReading | null;
  /** Trades the contract or bid package names. */
  contractTrades: string[];
  /** Each trade's price on the contract, less what's billed, when the office set them. */
  prices?: TradeLeft[];
  /** Earlier bills on this contract that weren't rejected. */
  earlier: { amount: number; split?: SplitPart[] | null }[];
  /** The file's name and what the sub typed about the bill. */
  hint?: string;
  extra?: { amount: number; reason: string } | null;
};
export type Suggestion = { split: SplitPart[] | null; note: SplitNote | null; extraAccount: string | null };

const toParts = (accounts: string[], amounts: number[]): SplitPart[] =>
  accounts.map((account, n) => ({ account, category: categoryFor(account), amount: amounts[n] })).filter((p) => p.amount > 0);

/** The split for a new bill: from its own lines, or else from the contract's prices, with what to check. */
export function suggestSplit(b: Bill): Suggestion {
  const check: string[] = [];
  const allowed = b.prices?.map((p) => p.account);
  let parts: SplitPart[] | null = null;
  let from: SplitNote["from"] = null;

  if (b.reading) {
    // Never approves or adds extra work: only says it's on there.
    const changes = b.reading.items.filter((i) => CHANGE.test(i.name) && (i.amount !== 0 || NO_PRICE_YET.test(i.detail)));
    if (changes.length) {
      const each = changes.map((i) => `${i.name} ${i.amount ? money(i.amount) : "(no price yet)"}${i.amount && NO_PRICE_YET.test(i.detail) ? ' (marked "price pending")' : ""}`);
      check.push(`This invoice lists changes: ${each.join("; ")}. Make sure you agreed to them. Approving the bill doesn't add them to the contract.`);
    }
    const read = fromLines(b, b.reading, allowed);
    parts = read.parts;
    check.push(...read.check);
    if (parts) from = "pdf";
  }

  if (!parts && b.prices) {
    const why = b.reading ? "" : "The invoice couldn't be read (a photo, handwriting, or lines that don't add up). ";
    // "Building C siding.jpg" says which trade it is.
    const named = lineTrades(b.hint ?? "").filter((t) => allowed!.includes(t));
    const use = named.length ? b.prices.filter((p) => named.includes(p.account)) : b.prices;
    parts = toParts(use.map((p) => p.account), shareOut(b.amount, use));
    from = "prices";
    check.push(
      named.length
        ? `${why}Its name or note says ${list(named)}, so it went there.`
        : `${why}It was shared by what's left on each trade's price in the contract. Change it if this bill is only for some of them.`,
    );
  } else if (!parts && !b.reading && b.contractTrades.length > 1) {
    check.push(`This contract covers ${list(b.contractTrades)}, and the invoice couldn't be read. Split it by hand below, or set Prices by trade once on the contract and the next ones split themselves.`);
  }

  const inExtra = b.extra ? lineTrades(b.extra.reason) : [];
  const extraAccount = b.extra && inExtra.length === 1 && parts?.some((p) => p.account === inExtra[0] && p.amount >= b.extra!.amount) ? inExtra[0] : null;
  return { split: parts, note: from || check.length ? { from, check } : null, extraAccount };
}

/** The bill by trade from the invoice's own lines. No parts = it's all one trade, or not sure enough. */
function fromLines(b: Bill, r: BillReading, allowed?: string[]): { parts: SplitPart[] | null; check: string[] } {
  if (b.amount !== r.due && b.amount !== r.total) {
    return { parts: null, check: [`The invoice says ${money(r.due)} is due, but this bill was entered as ${money(b.amount)}.`] };
  }
  const check: string[] = [];
  const byTrade = new Map<string, number>();
  const add = (t: string, amount: number) => byTrade.set(t, cents((byTrade.get(t) ?? 0) + amount));
  const priced = r.items.filter((i) => i.amount !== 0);
  const named = priced.map((i) => ({ i, trades: lineTrades(i.name) }));
  const sure = new Set(named.flatMap((n) => (n.trades.length === 1 ? n.trades : [])));
  const own = b.contractTrades.length === 1 ? b.contractTrades[0] : null;
  const shared: BillItem[] = [];
  const unnamed: BillItem[] = [];
  const quote = (items: BillItem[]) => list(items.map((i) => `"${i.name}" ${money(i.amount)}`));
  for (const { i, trades } of named) {
    // A line that doesn't name its trade: what's written under it can.
    const inDetail = trades.length ? trades : lineTrades(i.detail);
    const known = inDetail.filter((t) => sure.has(t));
    const picked = trades.length === 1 ? trades : known.length ? known : inDetail;
    if (picked.length === 1) add(picked[0], i.amount);
    else if (!inDetail.length && own) {
      add(own, i.amount);
      unnamed.push(i);
    } else shared.push(i);
  }
  const trades = [...byTrade.keys()];
  // One trade: nothing to split, unless the contract covers several and this bill is for one of them.
  if (trades.length < 2 && !(trades.length === 1 && !shared.length && (allowed ?? (b.contractTrades.length > 1 ? b.contractTrades : [])).includes(trades[0]))) {
    if (shared.length && (allowed || b.contractTrades.length > 1)) check.push("The invoice doesn't price each trade on its own line.");
    return { parts: null, check };
  }
  const odd = allowed ? trades.filter((t) => !allowed.includes(t)) : [];
  if (odd.length) return { parts: null, check: [...check, `The invoice has lines for ${list(odd)}, which has no price on the contract.`] };

  // Whole job so far, by trade. Lines that mix trades follow the ones that are sure.
  const share = (total: number, weights: number[]) => shareOut(total, trades.map((account, n) => ({ account, left: weights[n], price: weights[n] })));
  let whole = trades.map((t) => byTrade.get(t)!);
  if (whole.some((w) => w <= 0)) return { parts: null, check: [...check, "The invoice's lines come out below zero for one trade."] };
  if (unnamed.length) check.push(`${quote(unnamed)} ${unnamed.length > 1 ? "don't" : "doesn't"} name a trade, so ${unnamed.length > 1 ? "they" : "it"} went to ${own}.`);
  if (shared.length) {
    const more = share(cents(shared.reduce((t, i) => t + i.amount, 0)), whole);
    whole = whole.map((w, n) => cents(w + more[n]));
    const many = shared.length > 1;
    check.push(`${quote(shared)} ${many ? "mix" : "mixes"} trades without a price for each, so ${many ? "they were" : "it was"} shared the same way as the rest: ${trades.map((t, n) => `${t} ${money(more[n])}`).join(", ")}.`);
  }
  const lineSum = cents(whole.reduce((a, w) => a + w, 0));
  if (b.amount === lineSum) return { parts: toParts(trades, whole), check };

  // The invoice lists the whole job and this bill is what's left of it. Take off what each trade was already billed.
  const before = b.earlier.reduce((t, e) => t + e.amount, 0);
  const billed = trades.map((t) => b.earlier.reduce((sum, e) => sum + Number(e.split?.find((p) => p.account === t)?.amount ?? 0), 0));
  const rest = whole.map((w, n) => cents(w - billed[n]));
  if (cents(lineSum - before) === b.amount && cents(billed.reduce((a, x) => a + x, 0)) === cents(before) && rest.every((x) => x >= 0)) {
    return { parts: toParts(trades, rest), check };
  }
  check.push(`The invoice lists ${money(lineSum)} of work and this bill is ${money(b.amount)} of it. The earlier bills by trade aren't all here, so it was shared by each trade's part of the whole.`);
  return { parts: toParts(trades, share(b.amount, whole)), check };
}
