// Local mode: a real Postgres (PGlite, runs inside Node, nothing to install)
// stored in .local-data/, with the same migrations and row-level security as
// Supabase. Only used when PM_LOCAL=1.
import "server-only";
import fs from "fs";
import path from "path";
import { PGlite, types, type Transaction } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const parsers = {
  [types.NUMERIC]: (v: string) => Number(v),
  [types.INT8]: (v: string) => Number(v),
  [types.DATE]: (v: string) => v,
  [types.TIMESTAMPTZ]: (v: string) => new Date(v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).toISOString(),
};

type Holder = { db?: Promise<PGlite> };
const holder = globalThis as unknown as { __pmLocalDb?: Holder };
holder.__pmLocalDb ??= {};

function supabaseDir() {
  return path.join(process.cwd(), "supabase");
}

async function migrate(db: PGlite) {
  const dir = supabaseDir();
  const hasAuth = (await db.query("select 1 from pg_namespace where nspname = 'auth'")).rows.length > 0;
  if (!hasAuth) await db.exec(fs.readFileSync(path.join(dir, "tests", "auth_stub.sql"), "utf8"));
  await db.exec("create schema if not exists local_meta; create table if not exists local_meta.migrations (name text primary key, at timestamptz default now())");
  const done = new Set((await db.query<{ name: string }>("select name from local_meta.migrations")).rows.map((r) => r.name));
  const files = fs.readdirSync(path.join(dir, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    await db.transaction(async (tx) => {
      await tx.exec(fs.readFileSync(path.join(dir, "migrations", f), "utf8"));
      await tx.query("insert into local_meta.migrations (name) values ($1)", [f]);
    });
  }
  if (!done.has("seed.sql")) {
    await db.exec(fs.readFileSync(path.join(dir, "seed.sql"), "utf8"));
    await db.query("insert into local_meta.migrations (name) values ('seed.sql')");
  }
}

/**
 * The database's "today" (current_date) follows the business's time zone, not
 * the server's UTC clock, so waiver dates and expiry checks don't jump a day
 * ahead every afternoon in Alaska.
 */
async function setTimeZone(db: PGlite) {
  const tz = process.env.APP_TIME_ZONE || "America/Anchorage";
  if (!/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/.test(tz)) return;
  await db.exec(`set timezone to '${tz}'`);
}

/** Where the sign-in secret waits, beside the data folder, while a new database is made. */
export function secretAsidePath(dir: string): string {
  return `${dir.replace(/[\\/]+$/, "")}.session-secret`;
}

/** True once the database has been made in this folder. */
export function hasDatabase(dir: string): boolean {
  return fs.existsSync(path.join(dir, "PG_VERSION"));
}

export function localDataDir(): string {
  return process.env.PM_LOCAL_DATA_DIR || path.join(process.cwd(), ".local-data");
}

export function getLocalDb(): Promise<PGlite> {
  if (!holder.__pmLocalDb!.db) {
    holder.__pmLocalDb!.db = (async () => {
      const dataDir = localDataDir();
      // A new database needs an empty folder. An older version could leave the
      // sign-in secret there first (a browser with an old cookie), which crashed
      // start-up: move it beside the folder (never delete it) and move it back once
      // the database is made. A move cut short is finished on the next start.
      const secretFile = path.join(dataDir, "session-secret");
      const aside = secretAsidePath(dataDir);
      if (dataDir !== "memory") {
        fs.mkdirSync(dataDir, { recursive: true });
        if (!hasDatabase(dataDir) && fs.existsSync(secretFile)) fs.renameSync(secretFile, aside);
      }
      const db = new PGlite({ dataDir: dataDir === "memory" ? undefined : dataDir, extensions: { pgcrypto }, parsers });
      await db.waitReady;
      if (dataDir !== "memory" && fs.existsSync(aside)) {
        if (fs.existsSync(secretFile)) fs.rmSync(aside);
        else fs.renameSync(aside, secretFile);
      }
      await setTimeZone(db);
      await migrate(db);
      return db;
    })();
    holder.__pmLocalDb!.db.catch(() => (holder.__pmLocalDb!.db = undefined));
  }
  return holder.__pmLocalDb!.db;
}

/** Run as a signed-in app user (or anonymous), so row-level security applies like on Supabase. */
export async function asUser<T>(uid: string | null, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  const db = await getLocalDb();
  return db.transaction(async (tx) => {
    await tx.exec(uid ? "set local role authenticated" : "set local role anon");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? ""]);
    return fn(tx);
  });
}

/** Trusted access for local sign-in only. */
export async function asAdmin<T>(fn: (db: PGlite) => Promise<T>): Promise<T> {
  return fn(await getLocalDb());
}

/** End every sign-in this person has, on every device. No login with that email yet: nothing to do. */
export async function signOutEverywhere(email: string): Promise<void> {
  await asAdmin((db) =>
    db.query(
      `insert into public.session_epochs (user_id, epoch) select id, 1 from auth.users where lower(email) = $1
       on conflict (user_id) do update set epoch = public.session_epochs.epoch + 1, updated_at = now()`,
      [email.trim().toLowerCase()],
    ),
  );
}

/** The whole database plus uploaded files, as one .tar.gz. */
export async function dumpBackup(): Promise<Blob> {
  const db = await getLocalDb();
  return db.dumpDataDir("gzip");
}

/**
 * The backup format cuts paths off at 99 characters, so uploads with long names
 * come back with the end of the name missing. The database has every full name,
 * and the unique id at the front of a file name is never cut, so match on those.
 */
async function reconnectCutNames(db: PGlite, dir: string) {
  const has = await db.query<{ ok: boolean }>("select to_regclass('public.documents') is not null as ok");
  if (!has.rows[0]?.ok) return;
  const base = path.join(dir, "files");
  const { rows } = await db.query<{ storage_path: string }>("select storage_path from public.documents");
  for (const { storage_path } of rows) {
    const full = path.join(base, storage_path);
    if (!full.startsWith(base + path.sep) || fs.existsSync(full)) continue;
    const folder = path.dirname(full);
    const name = path.basename(full);
    if (!fs.existsSync(folder)) continue;
    const cut = fs.readdirSync(folder).find((f) => f.length > 36 && f.startsWith(name.slice(0, 36)) && name.startsWith(f));
    if (cut) fs.renameSync(path.join(folder, cut), full);
  }
}

/**
 * Replace everything with a backup. The backup is opened and checked in a new
 * folder first; the current data is renamed (never deleted) to
 * "<folder>-before-restore-<time>" so it can be put back by hand.
 */
export async function restoreBackup(backup: Blob): Promise<{ keptAt: string }> {
  const dir = localDataDir();
  if (dir === "memory") throw new Error("Nothing to restore into: the app is running without a data folder.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const incoming = `${dir}-incoming-${stamp}`;
  const kept = `${dir}-before-restore-${stamp}`;
  const check = new PGlite({ dataDir: incoming, loadDataDir: backup, extensions: { pgcrypto }, parsers });
  try {
    await check.query("select count(*) from public.projects");
  } catch {
    await check.close().catch(() => {});
    throw new Error("That file isn't a Job Manager backup.");
  }
  try {
    await reconnectCutNames(check, incoming);
  } finally {
    await check.close();
  }

  const current = holder.__pmLocalDb!.db;
  holder.__pmLocalDb!.db = undefined;
  if (current) await (await current.catch(() => null))?.close().catch(() => {});
  if (fs.existsSync(dir)) fs.renameSync(dir, kept);
  fs.renameSync(incoming, dir);
  const db = await getLocalDb(); // reopens and brings an older backup up to date
  // The backup's sign-out numbers are old, which would let signed-out devices back in.
  // Seconds since 1970 is always higher, so everyone signs in again.
  await db.query(
    `insert into public.session_epochs (user_id, epoch) select id, extract(epoch from now())::bigint from auth.users
     on conflict (user_id) do update set epoch = excluded.epoch, updated_at = now()`,
  );
  return { keptAt: kept };
}
