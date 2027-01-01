import { describe, expect, it } from "vitest";
import { textPdf } from "@/lib/pdf";

describe("textPdf", () => {
  it("writes a readable file whose object table points at each object", () => {
    const pdf = textPdf({ title: "Test (paper)", blocks: [{ heading: "Terms", text: "Pay José – 30 days.\n" + "word ".repeat(3000) }] }).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("Test \\(paper\\)");
    expect(pdf).toContain("Jos\xe9 \x96 30 days.");
    const pages = Number(pdf.match(/\/Count (\d+)/)![1]);
    expect(pages).toBeGreaterThan(3);
    expect(pdf).toContain(`page ${pages} of ${pages}`);
    const start = Number(pdf.match(/startxref\n(\d+)/)![1]);
    expect(pdf.slice(start, start + 4)).toBe("xref");
    [...pdf.slice(start).matchAll(/^(\d{10}) 00000 n /gm)].forEach((m, i) => {
      expect(pdf.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
  });
});
