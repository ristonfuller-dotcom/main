// The text of a typed PDF with where each piece sits on the page. No AI. A scan or a photo has none.
import "server-only";

/** A piece of text on a page. x and y are from the top left, in points. */
export type Piece = { text: string; x: number; y: number; w: number };

export const MAX_PAGES = 12;

/** Lines top to bottom, each with its pieces joined where they touch. Some software places each letter on its own. */
export function lines(pieces: Piece[]): Piece[][] {
  const sorted = pieces.filter((p) => p.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Piece[][] = [];
  for (const p of sorted) {
    const row = rows.find((l) => Math.abs(l[0].y - p.y) < 2.5);
    if (row) row.push(p);
    else rows.push([p]);
  }
  return rows.map((row) => {
    const out: Piece[] = [];
    for (const p of row.sort((a, b) => a.x - b.x)) {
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

/** Each page's pieces, one page at a time. Throws on a file that isn't a PDF. */
export async function* pdfPages(bytes: Uint8Array): AsyncGenerator<Piece[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const pieces: Piece[] = [];
      for (const item of (await page.getTextContent()).items) {
        if (!("str" in item) || !item.str) continue;
        const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
        pieces.push({ text: item.str, x, y, w: item.width });
      }
      // Fillable forms keep what was typed in form fields, not in the page's own text.
      for (const a of await page.getAnnotations()) {
        if (typeof a.fieldValue !== "string" || !a.fieldValue.trim() || a.fieldType !== "Tx") continue;
        const [x1, y1] = view.convertToViewportPoint(a.rect[0], a.rect[1]);
        const [x2, y2] = view.convertToViewportPoint(a.rect[2], a.rect[3]);
        pieces.push({ text: a.fieldValue, x: Math.min(x1, x2), y: Math.max(y1, y2) - 2, w: Math.abs(x2 - x1) });
      }
      yield pieces;
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
}
