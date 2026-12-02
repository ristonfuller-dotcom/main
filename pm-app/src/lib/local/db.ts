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

export function localDataDir(): string {
  return process.env.PM_LOCAL_DATA_DIR || path.join(process.cwd(), ".local-data");
}

export function getLocalDb(): Promise<PGlite> {
  if (!holder.__pmLocalDb!.db) {
    holder.__pmLocalDb!.db = (async () => {
      const dataDir = localDataDir();
      const db = new PGlite({ dataDir: dataDir === "memory" ? undefined : dataDir, extensions: { pgcrypto }, parsers });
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
