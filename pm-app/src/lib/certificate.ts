// Reads the end dates off a standard insurance certificate (ACORD 25). No AI: agents send these as PDFs
// with real text in a fixed layout, so we find the "POLICY EXP" column and see which section each date sits in.
// Nothing is guessed: a date we aren't sure of comes back empty, and the person types it in.
import "server-only";

/** A piece of text on a page. x and y are from the top left, in points. */
export type Piece = { text: string; x: number; y: number; w: number };

export type CertificateDates = {
  /** Commercial general liability end date, YYYY-MM-DD. */
  liability: string | null;
  /** Workers compensation end date. */
  workersComp: string | null;
  /** True only when we could read the certificate and nothing at all is filled in under workers comp. */
  workersCompBlank: boolean;
};

export const MAX_PAGES = 12;

const DATE = /\b(\d{1,2}) ?[/-] ?(\d{1,2}) ?[/-] ?(\d{4}|\d{2})\b/g;

function toIso(m: string, d: string, y: string): string | null {
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const dt = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
  if (year < 2000 || year > 2100 || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt.toISOString().slice(0, 10);
}

/** Pieces on the same line, joined where they touch. Some agents' software places each letter on its own. */
function runs(pieces: Piece[]): Piece[] {
  const sorted = pieces.filter((p) => p.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Piece[][] = [];
  for (const p of sorted) {
    const line = lines.find((l) => Math.abs(l[0].y - p.y) < 2.5);
    if (line) line.push(p);
    else lines.push([p]);
  }
  return lines.flatMap((line) => {
    const out: Piece[] = [];
    for (const p of line.sort((a, b) => a.x - b.x)) {
      const last = out[out.length - 1];
      const gap = last ? p.x - (last.x + last.w) : Infinity;
      if (last && gap < 5) {
        last.text += (gap > 1 && !/\s$/.test(last.text) ? " " : "") + p.text;
        last.w = Math.max(last.w, p.x + p.w - last.x);
      } else out.push({ ...p });
    }
    return out;
  });
}

/** The dates on one page, or null if it isn't a liability certificate we understand. */
export function readCertificatePage(pieces: Piece[]): CertificateDates | null {
  const all = runs(pieces);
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
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  try {
    // Usually page 1, but some subs send a packet (license, W-9, certificate) as one file.
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const pieces: Piece[] = [];
      for (const item of (await page.getTextContent()).items) {
        if (!("str" in item) || !item.str) continue;
        const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
        pieces.push({ text: item.str, x, y, w: item.width });
      }
      // Fillable certificates keep what the agent typed in form fields, not in the page's own text.
      for (const a of await page.getAnnotations()) {
        if (typeof a.fieldValue !== "string" || !a.fieldValue.trim() || a.fieldType !== "Tx") continue;
        const [x1, y1] = view.convertToViewportPoint(a.rect[0], a.rect[1]);
        const [x2, y2] = view.convertToViewportPoint(a.rect[2], a.rect[3]);
        pieces.push({ text: a.fieldValue, x: Math.min(x1, x2), y: Math.max(y1, y2) - 2, w: Math.abs(x2 - x1) });
      }
      const found = readCertificatePage(pieces);
      if (found) return found;
    }
    return null;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
