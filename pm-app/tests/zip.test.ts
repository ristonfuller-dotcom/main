import { execFileSync } from "child_process";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { crc32, makeZip } from "@/lib/zip";
import { csvLine } from "@/lib/draw-packet";

describe("draw packet zip", () => {
  it("computes standard CRC-32", () => {
    expect(crc32(Buffer.from("hello"))).toBe(0x3610a686);
  });

  it("writes a zip that unzip accepts, renaming duplicate names", () => {
    const zip = makeZip([
      { name: "1 Draw summary.csv", data: "a,b\r\n1,2" },
      { name: "Backup/inv.pdf", data: new Uint8Array([1, 2, 3]) },
      { name: "Backup/inv.pdf", data: new Uint8Array([4, 5]) },
    ]);
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const file = join(dir, "t.zip");
    writeFileSync(file, zip);
    let listing = "";
    try {
      listing = execFileSync("unzip", ["-l", file]).toString();
      execFileSync("unzip", ["-tq", file]);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // no unzip on this machine
      throw e;
    }
    expect(listing).toContain("Backup/inv.pdf");
    expect(listing).toContain("Backup/inv (2).pdf");
  });

  it("keeps spreadsheet cells safe", () => {
    expect(csvLine(["=HYPERLINK(1)", -500, 'a "b", c'])).toBe(`'=HYPERLINK(1),-500,"a ""b"", c"`);
  });
});
