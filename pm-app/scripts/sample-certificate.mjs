// A made-up insurance certificate PDF, laid out like the standard form (ACORD 25). For tests only.
// `fields` puts what was typed in fillable boxes, `letters` places each letter on its own.

export function sampleCertificate(o = {}) {
  const page = [];
  const fields = [];
  const esc = (t) => t.replace(/[\\()]/g, "\\$&");
  // y counts down from the top of a 612 x 792 page.
  // `rotate` draws the page sideways and marks it "turn 90", as some printers do.
  const put = (x, y, t, size = 6) => page.push(`BT /F1 ${size} Tf ${o.rotate ? `0 1 -1 0 ${y} ${x}` : `1 0 0 1 ${x} ${792 - y}`} Tm (${esc(t)}) Tj ET`);
  const typed = (x, y, t) => {
    if (o.fields) fields.push({ x, y, t });
    else if (o.letters) [...t].forEach((c, i) => put(x + i * 3.6, y, c));
    else put(x, y, t);
  };
  put(190, 40, "CERTIFICATE OF LIABILITY INSURANCE", 12);
  put(520, 30, "DATE (MM/DD/YYYY)");
  typed(525, 42, "01/02/2031");
  put(20, 130, "PRODUCER");
  typed(20, 142, "Sample Insurance Agency");
  put(20, 185, "INSURED");
  typed(20, 197, "Acme Plumbing LLC");
  put(330, 299, "POLICY EFF");
  put(375, 299, "POLICY EXP");
  put(328, 305, "(MM/DD/YYYY)");
  put(373, 305, "(MM/DD/YYYY)");
  put(75, 305, "TYPE OF INSURANCE");
  put(240, 305, "POLICY NUMBER");
  put(55, 314, "COMMERCIAL GENERAL LIABILITY");
  put(55, 385, "OTHER:");
  put(40, 395, "AUTOMOBILE LIABILITY");
  put(55, 455, "UMBRELLA LIAB");
  put(40, 487, "WORKERS COMPENSATION");
  put(40, 494, "AND EMPLOYERS' LIABILITY");
  put(178, 505, "N / A");
  put(40, 528, "DESCRIPTION OF OPERATIONS below");
  put(420, 487, "PER STATUTE");
  put(420, 528, "E.L. DISEASE - POLICY LIMIT");
  put(20, 572, "DESCRIPTION OF OPERATIONS / LOCATIONS / VEHICLES");
  put(20, 640, "CERTIFICATE HOLDER");
  put(20, 735, "ACORD 25 (2016/03)");
  const row = (y, dates, policy) => {
    if (policy) typed(215, y, policy);
    if (dates) {
      typed(328, y, dates[0]);
      typed(375, y, dates[1]);
    }
  };
  row(345, o.gl, o.gl && "GL-1000001");
  row(395, o.auto, o.auto && "CA-1000002");
  row(483, o.wc, o.wcPolicy ?? (o.wc && "WC-1000003"));
  row(545, o.bond, o.bond && "BOND-4");

  const objs = [];
  const stream = page.join("\n");
  const first = 6;
  const annots = fields.map((_, i) => `${first + i} 0 R`).join(" ");
  objs[1] = `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[${annots}]/DA(/F1 6 Tf 0 g)>>>>`;
  objs[2] = "<</Type/Pages/Kids[3 0 R]/Count 1>>";
  objs[3] = `<</Type/Page/Parent 2 0 R/MediaBox[${o.rotate ? "0 0 792 612]/Rotate 90" : "0 0 612 792]"}/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R/Annots[${annots}]>>`;
  objs[4] = `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`;
  objs[5] = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";
  fields.forEach((f, i) => {
    objs[first + i] = `<</Type/Annot/Subtype/Widget/FT/Tx/T(f${i})/V(${esc(f.t)})/Rect[${f.x} ${792 - f.y - 2} ${f.x + 38} ${792 - f.y + 6}]>>`;
  });
  let out = "%PDF-1.4\n";
  const at = [];
  for (let i = 1; i < objs.length; i++) {
    at[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${at.slice(1).map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer<</Size ${objs.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
