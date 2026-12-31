// A small stand-in for the Supabase client, covering exactly the calls this
// app makes, translated to SQL and run as the signed-in user so row-level
// security applies. Local mode only (PM_LOCAL=1).
import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { asAdmin, asUser } from "./db";
import { SESSION_MAX_AGE, readSession, signSession } from "./session";
import { VIEW_AS_COOKIE, effectiveUser, type TestKind } from "./view-as";

export const LOCAL_COOKIE = "pm_local_uid";

type Result = { data: unknown; error: { message: string; code?: string } | null; count: number | null };

const IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  const n = name.trim();
  if (!IDENT.test(n)) throw new Error(`Unsupported column or table name: ${name}`);
  return `"${n}"`;
}

// Embedded relations used by the app's selects, as PostgREST would infer them.
const RELATIONS: Record<string, { table: string; one: boolean; local: string; remote: string }> = {
  "projects.clients": { table: "clients", one: true, local: "client_id", remote: "id" },
  "projects.estimates": { table: "estimates", one: false, local: "id", remote: "project_id" },
};

function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function selectList(table: string, cols: string, alias: string): string {
  return splitTopLevel(cols)
    .map((c) => {
      if (c === "*") return `${alias}.*`;
      const m = c.match(/^([a-z_][a-z0-9_]*)\((.*)\)$/s);
      if (m) {
        const rel = RELATIONS[`${table}.${m[1]}`];
        if (!rel) throw new Error(`Unsupported embed ${table}.${m[1]}`);
        const inner = `select ${selectList(rel.table, m[2], "r")} from public.${ident(rel.table)} r where r.${ident(rel.remote)} = ${alias}.${ident(rel.local)}`;
        return rel.one
          ? `(select row_to_json(x) from (${inner} limit 1) x) as ${ident(m[1])}`
          : `(select coalesce(json_agg(row_to_json(x)), '[]'::json) from (${inner}) x) as ${ident(m[1])}`;
      }
      return `${alias}.${ident(c)}`;
    })
    .join(", ");
}

type Op = "select" | "insert" | "update" | "upsert" | "delete";

class Query implements PromiseLike<Result> {
  private op: Op = "select";
  private cols = "*";
  private returning: string | null = null;
  private values: Record<string, unknown>[] = [];
  private onConflict = "id";
  private filters: { sql: (p: (v: unknown) => string) => string }[] = [];
  private orders: string[] = [];
  private mode: "many" | "single" | "maybe" = "many";
  private countOnly = false;
  private limitN: number | null = null;

  constructor(
    private uid: string | null,
    private table: string,
  ) {
    ident(table);
  }

  select(cols = "*", opts?: { count?: string; head?: boolean }) {
    if (this.op === "select") {
      this.cols = cols;
      if (opts?.head) this.countOnly = true;
    } else this.returning = cols;
    return this;
  }
  insert(v: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = "insert";
    this.values = Array.isArray(v) ? v : [v];
    return this;
  }
  upsert(v: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
    this.op = "upsert";
    this.values = Array.isArray(v) ? v : [v];
    if (opts?.onConflict) this.onConflict = opts.onConflict;
    return this;
  }
  update(v: Record<string, unknown>) {
    this.op = "update";
    this.values = [v];
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push({ sql: (p) => `t.${ident(col)} = ${p(v)}` });
    return this;
  }
  neq(col: string, v: unknown) {
    this.filters.push({ sql: (p) => `t.${ident(col)} is distinct from ${p(v)}` });
    return this;
  }
  gte(col: string, v: unknown) {
    this.filters.push({ sql: (p) => `t.${ident(col)} >= ${p(v)}` });
    return this;
  }
  lte(col: string, v: unknown) {
    this.filters.push({ sql: (p) => `t.${ident(col)} <= ${p(v)}` });
    return this;
  }
  is(col: string, v: null) {
    if (v !== null) throw new Error("Only is(col, null) is supported");
    this.filters.push({ sql: () => `t.${ident(col)} is null` });
    return this;
  }
  limit(n: number) {
    this.limitN = Math.max(0, Math.floor(n));
    return this;
  }
  in(col: string, vs: unknown[]) {
    this.filters.push({ sql: (p) => `t.${ident(col)}::text = any(${p(vs.map(String))}::text[])` });
    return this;
  }
  not(col: string, op: string, v: string | null) {
    if (op === "is" && v === null) {
      this.filters.push({ sql: () => `t.${ident(col)} is not null` });
      return this;
    }
    if (v === null || op !== "in") throw new Error(`Unsupported filter not.${op}`);
    const list = v.replace(/^\(|\)$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
    this.filters.push({ sql: (p) => `not (t.${ident(col)}::text = any(${p(list)}::text[]))` });
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push(`t.${ident(col)} ${opts?.ascending === false ? "desc" : "asc"}`);
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }

  private build(): { sql: string; params: unknown[] } {
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const t = `public.${ident(this.table)} as t`;
    const where = () => (this.filters.length ? ` where ${this.filters.map((f) => f.sql(p)).join(" and ")}` : "");
    const ret = () => (this.returning !== null ? ` returning ${selectList(this.table, this.returning, "t")}` : "");

    if (this.op === "select") {
      if (this.countOnly) return { sql: `select count(*) as count from ${t}${where()}`, params };
      const order = this.orders.length ? ` order by ${this.orders.join(", ")}` : "";
      const lim = this.limitN !== null ? ` limit ${this.limitN}` : "";
      return { sql: `select ${selectList(this.table, this.cols, "t")} from ${t}${where()}${order}${lim}`, params };
    }
    if (this.op === "delete") return { sql: `delete from ${t}${where()}${ret()}`, params };
    if (this.op === "update") {
      const sets = Object.entries(this.values[0]).map(([k, v]) => `${ident(k)} = ${p(v)}`);
      return { sql: `update ${t} set ${sets.join(", ")}${where()}${ret()}`, params };
    }
    // insert / upsert
    const columns = [...new Set(this.values.flatMap((r) => Object.keys(r)))];
    const rows = this.values.map(
      (r) => `(${columns.map((c) => (c in r ? p(r[c]) : "default")).join(", ")})`,
    );
    let sql = `insert into ${t} (${columns.map(ident).join(", ")}) values ${rows.join(", ")}`;
    if (this.op === "upsert") {
      const keys = this.onConflict.split(",").map((k) => k.trim());
      const updates = columns.filter((c) => !keys.includes(c)).map((c) => `${ident(c)} = excluded.${ident(c)}`);
      sql += ` on conflict (${keys.map(ident).join(", ")}) ${updates.length ? `do update set ${updates.join(", ")}` : "do nothing"}`;
    }
    return { sql: sql + ret(), params };
  }

  async run(): Promise<Result> {
    try {
      const { sql, params } = this.build();
      const res = await asUser(this.uid, (tx) => tx.query<Record<string, unknown>>(sql, params));
      if (this.countOnly) return { data: null, error: null, count: Number(res.rows[0]?.count ?? 0) };
      const returnsRows = this.op === "select" || this.returning !== null;
      if (!returnsRows) return { data: null, error: null, count: null };
      const rows = res.rows;
      if (this.mode === "many") return { data: rows, error: null, count: null };
      if (rows.length > 1 || (this.mode === "single" && rows.length === 0)) {
        return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" }, count: null };
      }
      return { data: rows[0] ?? null, error: null, count: null };
    } catch (e) {
      const err = e as { message?: string; code?: string };
      return { data: null, error: { message: err.message ?? String(e), code: err.code }, count: null };
    }
  }

  then<A = Result, B = never>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, fail);
  }
}

async function rpc(uid: string | null, fn: string, args: Record<string, unknown> = {}): Promise<Result> {
  try {
    const params: unknown[] = [];
    const named = Object.entries(args).map(([k, v]) => {
      params.push(v);
      return `${ident(k)} => $${params.length}`;
    });
    const res = await asUser(uid, (tx) =>
      tx.query<Record<string, unknown>>(`select * from public.${ident(fn)}(${named.join(", ")})`, params),
    );
    const cols = res.fields.map((f) => f.name);
    const scalar = cols.length === 1 && cols[0] === fn;
    return { data: scalar ? res.rows[0]?.[fn] ?? null : res.rows, error: null, count: null };
  } catch (e) {
    const err = e as { message?: string; code?: string };
    return { data: null, error: { message: err.message ?? String(e), code: err.code }, count: null };
  }
}

/**
 * The test account the owner is looking through (Test logins), or null. The owner's own
 * sign-in stays in place underneath; see lib/local/view-as.ts.
 */
export const viewingAs = cache(async (): Promise<{ ownerId: string; userId: string; kind: TestKind } | null> => {
  const signedIn = await signedInUserId();
  if (!signedIn) return null;
  const view = await effectiveUser(signedIn, (await cookies()).get(VIEW_AS_COOKIE)?.value);
  return view ? { ownerId: signedIn, userId: view.id, kind: view.kind } : null;
});

/** The login behind this browser's cookie, or null if there is none or it was signed out everywhere since. */
const signedInUser = cache(async (): Promise<{ id: string; email: string } | null> => {
  const s = readSession((await cookies()).get(LOCAL_COOKIE)?.value);
  if (!s) return null;
  const { rows } = await asAdmin((db) =>
    db.query<{ id: string; email: string }>(
      `select u.id, u.email from auth.users u left join public.session_epochs e on e.user_id = u.id
        where u.id = $1 and coalesce(e.epoch, 0) = $2`,
      [s.uid, s.epoch],
    ),
  );
  return rows[0] ?? null;
});

/** The person actually signed in (the owner, even while viewing as a test login). */
export const signedInUserId = async (): Promise<string | null> => (await signedInUser())?.id ?? null;

/** Who the app acts as. Looked up once per page view, not once per query helper. */
const currentUser = cache(async (): Promise<{ id: string; email: string } | null> => {
  const view = await viewingAs();
  if (!view) return signedInUser();
  const rows = await asAdmin((db) => db.query<{ id: string; email: string }>("select id, email from auth.users where id = $1", [view.userId]));
  return rows.rows[0] ?? null;
});

export async function createLocalClient() {
  const user = await currentUser();
  const uid = user?.id ?? null;
  return {
    from: (table: string) => new Query(uid, table),
    rpc: (fn: string, args?: Record<string, unknown>) => rpc(uid, fn, args),
    auth: {
      getUser: async () => ({ data: { user: user ? { ...user, aud: "authenticated" } : null }, error: null }),
      signOut: async () => {
        const store = await cookies();
        store.delete(LOCAL_COOKIE);
        store.delete(VIEW_AS_COOKIE);
        return { error: null };
      },
    },
  };
}

/** Finds or creates the login for an email and sets the signed cookie. */
export async function localSignIn(email: string, how: "password" | "link" | "pc" = "pc"): Promise<void> {
  const clean = email.trim().toLowerCase();
  const id = await asAdmin(async (db) => {
    const found = await db.query<{ id: string }>("select id from auth.users where lower(email) = $1", [clean]);
    return found.rows[0]?.id ?? (await db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [clean])).rows[0].id;
  });
  // A new sign-in always starts as yourself, never inside an earlier test view.
  (await cookies()).delete(VIEW_AS_COOKIE);
  await setSignInCookie(id);
  // For Sign-in activity, after the cookie is set and without waiting: a slow or failed
  // write must never hold up or stop someone signing in.
  void asAdmin((db) => db.query("insert into public.sign_ins (user_id, how) values ($1, $2)", [id, how])).catch(() => {});
}

/** Sign this browser in with the person's current number. Also keeps you signed in here after signOutEverywhere. */
export async function setSignInCookie(id: string): Promise<void> {
  const { rows } = await asAdmin((db) => db.query<{ epoch: number }>("select epoch from public.session_epochs where user_id = $1", [id]));
  (await cookies()).set(LOCAL_COOKIE, signSession(id, rows[0]?.epoch ?? 0), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
    secure: process.env.PM_ONLINE === "1",
  });
}

/** People who have signed in locally, for the quick switch on the sign-in page. */
export async function localPeople(): Promise<{ email: string; role: string }[]> {
  const res = await asAdmin((db) =>
    db.query<{ email: string; role: string }>("select email, role::text as role from public.profiles order by created_at"),
  );
  return res.rows;
}
