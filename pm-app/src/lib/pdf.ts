import "server-only";

// A small text-to-PDF writer for signed papers: a title, headings and wrapped
// paragraphs on letter pages, with page numbers. No extra package. It uses the
// two Helvetica fonts every PDF reader has built in.

export type PdfBlock = { heading?: string; text?: string };

// Helvetica advance widths (1/1000 em) for characters 32 to 126.
const W = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];
// Characters outside Latin-1 that Windows-1252 (the PDF's encoding) still has.
const CP1252: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
};

/** One byte per character. Letters the font doesn't have lose their accent, or become "?". */
function encode(s: string): number[] {
  return [...s.normalize("NFC")].map((ch) => {
    const c = ch.codePointAt(0)!;
    if ((c >= 32 && c <= 126) || (c >= 160 && c <= 255)) return c;
    if (CP1252[ch]) return CP1252[ch];
    const plain = ch.normalize("NFD").charCodeAt(0);
    return plain >= 32 && plain <= 126 ? plain : 63;
  });
}

// Accented and special characters count as wide, so a line never runs off the page.
const width = (bytes: number[], size: number, bold: boolean) =>
  (bytes.reduce((t, b) => t + (b >= 32 && b <= 126 ? W[b - 32] : 667), 0) / 1000) * size * (bold ? 1.08 : 1);

function wrap(text: string, size: number, bold: boolean, max: number): number[][] {
  const out: number[][] = [];
  for (const para of text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n")) {
    let line: number[] = [];
    for (const word of para.split(" ")) {
      let w = encode(word);
      const joined = line.length ? [...line, 32, ...w] : w;
      if (width(joined, size, bold) <= max) {
        line = joined;
        continue;
      }
      if (line.length) out.push(line);
      // A single word wider than the page is cut.
      while (width(w, size, bold) > max) {
        let n = w.length;
        while (n > 1 && width(w.slice(0, n), size, bold) > max) n--;
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

const str = (bytes: number[]) => `(${bytes.map((b) => (b === 40 || b === 41 || b === 92 ? "\\" : "") + String.fromCharCode(b)).join("")})`;

export function textPdf({ title, blocks }: { title: string; blocks: PdfBlock[] }): Buffer {
  const PAGE_W = 612, PAGE_H = 792, M = 60, max = PAGE_W - 2 * M;
  const pages: string[][] = [[]];
  let y = PAGE_H - M;
  const put = (line: number[], size: number, bold: boolean, lead: number) => {
    if (y - lead < M) {
      pages.push([]);
      y = PAGE_H - M;
    }
    y -= lead;
    if (line.length) pages.at(-1)!.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${M} ${y.toFixed(1)} Td ${str(line)} Tj ET`);
  };
  for (const l of wrap(title, 16, true, max)) put(l, 16, true, 21);
  y -= 6;
  for (const b of blocks) {
    if (b.heading) {
      // Keep a heading with at least two lines of what follows.
      if (y - 60 < M) {
        pages.push([]);
        y = PAGE_H - M;
      }
      y -= 6;
      for (const l of wrap(b.heading, 11, true, max)) put(l, 11, true, 15);
    }
    if (b.text) for (const l of wrap(b.text, 10, false, max)) put(l, 10, false, 13.5);
    y -= 5;
  }

  // Objects: 1 catalog, 2 page list, 3-4 fonts, 5 info, then a page and its content for each page.
  const obj: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Title ${str(encode(title))} >>`,
  ];
  pages.forEach((ops, i) => {
    const foot = encode(`${title.slice(0, 80)} - page ${i + 1} of ${pages.length}`);
    const body = [...ops, `BT /F1 8 Tf ${M} 32 Td ${str(foot)} Tj ET`].join("\n");
    obj.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    obj.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const at: number[] = [];
  obj.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${obj.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
