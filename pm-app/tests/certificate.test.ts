import { describe, expect, it } from "vitest";
import { readCertificate } from "@/lib/certificate";
import { sampleCertificate } from "../scripts/sample-certificate.mjs";

const gl: [string, string] = ["10/15/2030", "10/15/2031"];
const wc: [string, string] = ["3/1/2031", "3/1/2032"];

describe("reading dates off an insurance certificate", () => {
  it("reads liability and workers comp when they end on different days", async () => {
    expect(await readCertificate(sampleCertificate({ gl, auto: ["05/09/2030", "05/09/2031"], wc }))).toEqual({
      liability: "2031-10-15",
      workersComp: "2032-03-01",
      workersCompBlank: false,
    });
  });

  it("says workers comp is blank, though the section is printed on the form", async () => {
    expect(await readCertificate(sampleCertificate({ gl }))).toEqual({ liability: "2031-10-15", workersComp: null, workersCompBlank: true });
  });

  it("doesn't take the auto or bond dates for liability or workers comp", async () => {
    const r = await readCertificate(sampleCertificate({ auto: ["05/09/2030", "05/09/2031"], bond: ["07/09/2030", "07/09/2031"] }));
    expect(r).toEqual({ liability: null, workersComp: null, workersCompBlank: true });
  });

  it("doesn't call workers comp blank when a policy is there without dates", async () => {
    expect(await readCertificate(sampleCertificate({ gl, wcPolicy: "WC-77" }))).toMatchObject({ workersComp: null, workersCompBlank: false });
  });

  it("reads fillable certificates, letter-by-letter text, two-digit years and sideways pages", async () => {
    const want = { liability: "2031-10-15", workersComp: "2032-03-01", workersCompBlank: false };
    expect(await readCertificate(sampleCertificate({ gl, wc, fields: true }))).toEqual(want);
    expect(await readCertificate(sampleCertificate({ gl, wc, letters: true }))).toEqual(want);
    expect(await readCertificate(sampleCertificate({ gl: ["10/15/30", "10/15/31"], wc }))).toEqual(want);
    expect(await readCertificate(sampleCertificate({ gl, wc, rotate: true }))).toEqual(want);
  });

  it("leaves an impossible date empty", async () => {
    expect(await readCertificate(sampleCertificate({ gl: ["10/15/2030", "13/45/2031"] }))).toMatchObject({ liability: null });
  });

  it("gives up on a PDF with no text, and throws on a file that isn't a PDF", async () => {
    const blank = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
    expect(await readCertificate(new Uint8Array(Buffer.from(blank)))).toBeNull();
    await expect(readCertificate(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});
