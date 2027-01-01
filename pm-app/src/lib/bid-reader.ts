// Reads a sub's typed bid PDF: the total, and what it says is left out or priced
// separately. No AI and no cost. The sub always checks it before it's sent, so
// anything unclear comes back empty instead of guessed.
import "server-only";
import { lines, pdfPages, type Piece } from "./pdf-text";

export type BidReading = {
  /** Null when there's no clear total, or two different ones. */
  total: number | null;
  /** Lines that read as left out, by others, or at their own price. */
  leftOut: string[];
  /** False for a scan, a photo or anything else without typed words. */
  typed: boolean;
};

const AMOUNT = /\$ ?\d[\d,]*(?:\.\d{2})?(?![\d%])|(?<![\d.,])\d{1,3}(?:,\d{3})+(?:\.\d{2})?(?![\d%])|(?<![\d.,])\d+\.\d{2}(?![\d%])/g;
const amounts = (s: string) => [...s.matchAll(AMOUNT)].map((m) => Number(m[0].replace(/[^\d.]/g, ""))).filter((n) => n > 0);

/** Priced on its own, so it's never the total. */
const SEPARATE = /\b(alternates?|alt\.? ?#?\d|allowances?|optional|options?|add(itional|er)?|deducts?|extra|unit price|per (hour|hr|sf|lf|sq|sheet|day)|hourly|t ?& ?m|time (and|&) materials?)\b/i;
const NOT_TOTAL = /\b(sub-?total|tax|deposit|down ?payment|balance|retainage|discount|square (feet|foot|ft)|sq\.? ?ft|total (sf|lf|area|hours|for (phase|building|unit|floor)))\b/i;
/** Best name for it first. */
const TOTAL = [
  /\b(grand total|total (bid|price|amount|cost|proposal|estimate|quote|contract|job|project)|(bid|proposal|contract|estimate|quote|project|job) (total|amount|price)|total lump sum|lump ?sum (total|price|bid))\b/i,
  /\btotal\b(?! (labor|materials?)\b)/i,
  /\b(total (labor|materials?)|base bid|lump ?sum|our (bid|price)|for the sum of|sum of|price)\b/i,
];

const HEAD = /^\W*((exclusions?|excluded|exclu(des|ding)|not included|items? not included|work not included|does not include|not in (this|our|the) (bid|price|proposal|quote)|by others|(work|items?|provided|supplied) by (others|owner|the owner|gc|contractor))( (items?|from (this )?(bid|proposal|price|quote)|in (this |our )?(bid|price|proposal|quote)))*)\s*(:|-|–|\.|$)\s*(.*)$/i;
const SAYS_OUT = /\b(exclud(es?|ed|ing)|exclusions?|not (be )?included|(does|do)(n['’]t| not) include|by others|by (the )?(owner|gc|general contractor)|not in (this|our) (bid|price|proposal|quote))\b/i;
/** Where a list of exclusions stops. */
const NEXT_PART = /^\W*(inclu(des?|ded|sions?)|scope|sub-?total|total|grand total|base bid|bid (amount|total|price)|price|terms|payment|warranty|acceptance|accepted|signature|signed|thank|sincerely|respectfully|notes?|alternates?|allowances?|schedule|qualifications?|clarifications?|assumptions?|this (bid|proposal|quote|price)|(bid|proposal|quote|price) (is )?(good|valid)|date|page \d)\b/i;
const BULLET = /^\s*(?:[•·●▪◦*\-–—>]+|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+/i;

/** The bid on these pages. */
export function readBidPages(pages: Piece[][]): BidReading {
  const rows = pages.flatMap((p) => lines(p).map((r) => ({ y: r[0].y, text: r.map((x) => x.text.trim()).join("  ").trim() })));
  const typed = rows.some((r) => /[a-z]{3}/i.test(r.text));

  const found: Set<number>[] = TOTAL.map(() => new Set());
  rows.forEach((r, i) => {
    const n = TOTAL.findIndex((t) => t.test(r.text));
    if (n < 0 || SEPARATE.test(r.text) || NOT_TOTAL.test(r.text)) return;
    const here = amounts(r.text);
    // "Total" on one line with the number under it.
    const under = rows[i + 1]?.text ?? "";
    const use = here.length ? here : /^[$\d,.\s]+$/.test(under) ? amounts(under) : [];
    if (use.length) found[n].add(use[use.length - 1]);
  });
  const best = found.find((f) => f.size);
  // No line called a total: one dollar amount on the whole bid can only be the price.
  const only = new Set(rows.filter((r) => !SEPARATE.test(r.text)).flatMap((r) => [...r.text.matchAll(/\$ ?\d[\d,]*(?:\.\d{2})?/g)].map((m) => Number(m[0].replace(/[^\d.]/g, "")))));
  const pick = best ?? only;
  const total = pick.size === 1 ? [...pick][0] || null : null;

  const leftOut: string[] = [];
  const add = (s: string) => {
    const t = s.replace(BULLET, "").replace(/\s+/g, " ").trim();
    if (/[a-z]{3}/i.test(t) && t.length <= 300 && !leftOut.includes(t)) leftOut.push(t);
  };
  let inList = false;
  let bulleted = false;
  rows.forEach((r, i) => {
    const gap = i ? r.y - rows[i - 1].y : 0;
    const head = r.text.match(HEAD);
    if (head) {
      inList = true;
      bulleted = false;
      add(head[head.length - 1]);
      return;
    }
    const isTotal = TOTAL[0].test(r.text) || (TOTAL[1].test(r.text) && amounts(r.text).length > 0);
    if (inList && (NEXT_PART.test(r.text) || isTotal || gap < 0 || (gap > 40 && leftOut.length > 0))) inList = false;
    if (inList) {
      const bullet = BULLET.test(r.text);
      // A line that wrapped belongs to the one above it.
      if (leftOut.length && !bullet && (bulleted || /^[a-z]/.test(r.text))) leftOut[leftOut.length - 1] = `${leftOut[leftOut.length - 1]} ${r.text}`.replace(/\s+/g, " ");
      else add(r.text);
      bulleted ||= bullet;
    } else if (SAYS_OUT.test(r.text) || (SEPARATE.test(r.text) && !/change order/i.test(r.text) && amounts(r.text).length > 0)) add(r.text);
  });
  return { total, leftOut: leftOut.slice(0, 25), typed };
}

/** Reads the PDF. Null when it isn't one, or it's damaged. */
export async function readBid(bytes: Uint8Array): Promise<BidReading | null> {
  try {
    const pages: Piece[][] = [];
    for await (const p of pdfPages(bytes)) pages.push(p);
    return readBidPages(pages);
  } catch {
    return null;
  }
}
