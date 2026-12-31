// A backup must bring every uploaded file back under the name the database
// knows, even when the backup format cut the end of a long name off.
import fs from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { asAdmin, dumpBackup, getLocalDb, restoreBackup } from "@/lib/local/db";

let root: string;
const before = process.env.PM_LOCAL_DATA_DIR;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jm-backup-"));
  process.env.PM_LOCAL_DATA_DIR = path.join(root, "data");
});
afterAll(async () => {
  await (await getLocalDb()).close();
  if (before === undefined) delete process.env.PM_LOCAL_DATA_DIR;
  else process.env.PM_LOCAL_DATA_DIR = before;
  fs.rmSync(root, { recursive: true, force: true });
});

it("restores uploads with long names, look-alikes and short names", async () => {
  const folder = randomUUID();
  const names = ["Sample house plans signed 01-15-26.pdf", "Sample house plans signed 02-20-26.pdf", "short.pdf"];
  const paths = names.map((n) => `${folder}/${randomUUID()}-${n}`);
  const onDisk = (p: string) => path.join(root, "data", "files", p);
  await asAdmin(async (db) => {
    for (const [i, p] of paths.entries()) {
      await db.query("insert into documents (file_name, storage_path, doc_kind, content_type, size_bytes) values ($1, $2, 'greeting_audio', 'audio/mpeg', 1)", [names[i], p]);
      fs.mkdirSync(path.dirname(onDisk(p)), { recursive: true });
      fs.writeFileSync(onDisk(p), `contents of ${p}`);
    }
  });

  await restoreBackup(await dumpBackup());

  for (const p of paths) expect(fs.existsSync(onDisk(p)) && fs.readFileSync(onDisk(p), "utf8")).toBe(`contents of ${p}`);
  expect(fs.readdirSync(path.dirname(onDisk(paths[0])))).toHaveLength(3);
}, 60000);
