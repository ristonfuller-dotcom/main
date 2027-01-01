// A made-up sub's invoice PDF: words on the left, amounts on the right. For tests only.
// A row is [words, amount], words alone, or [smaller words under a line].
export function sampleInvoice(rows) {
  const esc = (t) => t.replace(/[\\()]/g, "\\$&");
  const text = ["Example Mechanical LLC", "INVOICE", ...rows].flatMap((row, n) => {
    const [words, amount] = [row].flat();
    const at = (x, t) => `BT /F1 10 Tf 1 0 0 1 ${x} ${750 - n * 16} Tm (${esc(t)}) Tj ET`;
    return amount ? [at(40, words), at(500, amount)] : [at(40, words)];
  });
  const stream = text.join("\n");
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
