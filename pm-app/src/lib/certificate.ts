// Reads the end dates off a standard insurance certificate (ACORD 25). No AI: agents send these as PDFs
// with real text in a fixed layout, so we find the "POLICY EXP" column and see which section each date sits in.
// Nothing is guessed: a date we aren't sure of comes back empty, and the person types it in.
import "server-only";
import { lines, pdfPages, type Piece } from "./pdf-text";

export type CertificateDates = {
  /** Commercial general liability end date, YYYY-MM-DD. */
  liability: string | null;
  /** Workers compensation end date. */
  workersComp: string | null;
  /** True only when we could read the certificate and nothing at all is filled in under workers comp. */
  workersCompBlank: boolean;
};

const DATE = /\b(\d{1,2}) ?[/-] ?(\d{1,2}) ?[/-] ?(\d{4}|\d{2})\b/g;

function toIso(m: string, d: string, y: string): string | null {
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
  if (year < 2000 || year > 2100 || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt.toISOString().slice(0, 10);
}

/** The dates on one page, or null if it isn't a liability certificate we understand. */
export function readCertificatePage(pieces: Piece[]): CertificateDates | null {
  const all = lines(pieces).flat();
  const find = (re: RegExp, after = -1) => all.filter((r) => re.test(r.text) && r.y > after).sort((a, b) => a.y - b.y)[0];
  // The insuring sections, top to bottom. All of them are printed on every certificate, filled in or not.
  const gl = find(/COMMERCIAL GENERAL LIABILITY|^\W*GENERAL LIABILITY/i);
  const auto = gl && find(/AUTOMOBILE LIABILITY/i, gl.y);
  const wc = auto && find(/WORKERS['’]? COMPENSATION/i, auto.y);
  const wcEnd = wc && find(/DESCRIPTION OF OPERATIONS/i, wc.y);
  if (!gl || !auto || !wc || !wcEnd) return null;

  // The column headings sit just above the first section.
  const above = all.filter((r) => r.y < gl.y + 2 && r.y > gl.y - 45);
  const middle = (r: Piece, m: RegExpExecArray) => r.x + (r.w * (m.index + m[0].length / 2)) / r.text.length;
  const heading = (re: RegExp) => {
    for (const r of above) {
      const m = re.exec(r.text);
      if (m) return middle(r, m);
    }
    return null;
  };
  const eff = heading(/POLICY\s+EFF(ECTIVE)?/i);
  const exp = heading(/POLICY\s+EXP(IRATION)?/i);
  const number = heading(/POLICY\s+NUMBER/i);
  if (eff === null || exp === null || number === null || exp <= eff) return null;

  const half = (exp - eff) / 2;
  const section = (top: number, bottom: number) => {
    const inside = all.filter((r) => r.y > top && r.y < bottom);
    const ends = new Set<string>();
    let dates = 0;
    let unreadable = false;
    for (const r of inside) {
      for (const m of r.text.matchAll(DATE)) {
        const at = middle(r, m as unknown as RegExpExecArray);
        if (at < eff - half * 2 || at > exp + half * 2) continue; // not in the date columns
        dates++;
        if (at < exp - half) continue; // the start date
        const iso = toIso(m[1], m[2], m[3]);
        if (iso) ends.add(iso);
        else unreadable = true;
      }
    }
    // Anything typed from the policy number column through the date columns means it isn't blank.
    const from = number - (eff - number) * 0.75;
    const typed = (r: Piece) => r.x + r.w / 2 > from && r.x + r.w / 2 < exp + half && r.text.replace(/[^A-Z0-9]/gi, "").length >= 3;
    const filled = dates > 0 || inside.some(typed);
    return { end: ends.size === 1 && !unreadable ? [...ends][0] : null, filled };
  };
  // A date can sit a little above its section's name, so each section starts slightly early.
  const early = 8;
  const liability = section(gl.y - early, auto.y - early);
  const comp = section(wc.y - early, wcEnd.y + 2);
  return { liability: liability.end, workersComp: comp.end, workersCompBlank: !comp.filled };
}

/** Reads a certificate PDF. Null when it's a scan, a photo, a different form, or damaged. */
export async function readCertificate(bytes: Uint8Array): Promise<CertificateDates | null> {
  // Usually page 1, but some subs send a packet (license, W-9, certificate) as one file.
  for await (const pieces of pdfPages(bytes)) {
    const found = readCertificatePage(pieces);
    if (found) return found;
  }
  return null;
}
