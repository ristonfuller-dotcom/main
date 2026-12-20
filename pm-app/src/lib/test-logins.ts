// Test logins (owner only, built-in database mode): the owner's own Test Sub and Test Owner
// accounts, registered once, then opened from the chooser without signing out.
// Security notes: every check uses the person actually signed in (never the account being
// viewed), only accounts the owner registered can be viewed, and an account can only be
// registered if its email is one of the owner's own "+" addresses (owner+anything@same domain),
// so a real sub's or client's login can never be picked.
import "server-only";
import { asAdmin } from "@/lib/local/db";
import { signedInUserId } from "@/lib/local/client";
import type { TestKind } from "@/lib/local/view-as";

export type Owner = { id: string; email: string };

/** The signed-in person if they are the owner (even while viewing as a test login), else null. */
export async function realOwner(): Promise<Owner | null> {
  const id = await signedInUserId();
  if (!id) return null;
  const { rows } = await asAdmin((db) =>
    db.query<Owner>("select p.id, u.email from public.profiles p join auth.users u on u.id = p.id where p.id = $1 and p.role = 'owner'", [id]),
  );
  return rows[0] ?? null;
}

/** Is `email` one of the owner's own "+" addresses (owner+something@same domain)? */
export function isOwnerAlias(ownerEmail: string, email: string | null | undefined): boolean {
  if (!email) return false;
  const [local, domain] = ownerEmail.trim().toLowerCase().split("@");
  const e = email.trim().toLowerCase();
  if (!local || !domain) return false;
  const m = e.match(/^([^@+]+)\+([^@]+)@([^@]+)$/);
  return !!m && m[1] === local.split("+")[0] && m[3] === domain;
}

export type Registered = { kind: TestKind; user_id: string; name: string; email: string };
export type Candidate = { kind: TestKind; id: string; name: string; email: string };

/** Registered test logins, with the name of the sub or client each is linked to. */
export async function registeredTestLogins(): Promise<Registered[]> {
  const { rows } = await asAdmin((db) =>
    db.query<Registered>(
      `select t.kind, t.user_id, coalesce(s.name, c.name, u.email) as name, u.email
         from public.test_logins t
         join auth.users u on u.id = t.user_id
         join public.profiles p on p.id = t.user_id
         left join public.subs s on t.kind = 'sub' and s.id = p.sub_id
         left join public.clients c on t.kind = 'client' and c.id = p.client_id
        order by t.kind desc`,
    ),
  );
  return rows;
}

/** Subs and clients whose email is one of the owner's "+" addresses: the only ones that can be registered. */
export async function testLoginCandidates(owner: Owner): Promise<Candidate[]> {
  const { rows } = await asAdmin((db) =>
    db.query<Candidate>(
      `select 'sub' as kind, id, name, email from public.subs where email is not null
       union all
       select 'client' as kind, id, name, email from public.clients where email is not null`,
    ),
  );
  return rows.filter((r) => isOwnerAlias(owner.email, r.email));
}

/**
 * Register a sub or client record as the owner's test login of that kind. The record's
 * email must be an owner "+" address; its login is made if it doesn't exist yet, and must
 * end up linked to exactly that record with the matching role.
 */
export async function registerTestLogin(owner: Owner, kind: TestKind, recordId: string): Promise<string | null> {
  if (kind !== "sub" && kind !== "client") return "Pick a test sub or a test owner.";
  return asAdmin((db) =>
    db.transaction(async (tx) => {
      const table = kind === "sub" ? "public.subs" : "public.clients";
      const rec = (await tx.query<{ id: string; email: string | null }>(`select id, email from ${table} where id = $1`, [recordId])).rows[0];
      if (!rec) return "That record isn't there anymore.";
      if (!isOwnerAlias(owner.email, rec.email)) return "Only a record with one of your own + email addresses can be a test login.";
      const email = rec.email!.trim().toLowerCase();
      const others = await tx.query<{ n: number }>(`select count(*)::int as n from ${table} where lower(email) = $1`, [email]);
      if ((others.rows[0]?.n ?? 0) !== 1) return "More than one record uses that email. Give the test one its own address first.";
      let uid = (await tx.query<{ id: string }>("select id from auth.users where lower(email) = $1", [email])).rows[0]?.id;
      // No login yet: make one. Signing up links it to the record with the same email.
      uid ??= (await tx.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
      const prof = (await tx.query<{ role: string; sub_id: string | null; client_id: string | null }>(
        "select role::text as role, sub_id, client_id from public.profiles where id = $1",
        [uid],
      )).rows[0];
      const linked = kind === "sub" ? prof?.role === "sub" && prof.sub_id === recordId : prof?.role === "client" && prof.client_id === recordId;
      if (!linked) return "That login is set up as something else, so it can't be a test login.";
      await tx.query(
        `insert into public.test_logins (kind, user_id, added_by) values ($1, $2, $3)
         on conflict (kind) do update set user_id = excluded.user_id, added_by = excluded.added_by, added_at = now()`,
        [kind, uid, owner.id],
      );
      return null;
    }),
  );
}

/** Should this sign-in land on the chooser? Owner, with at least one test login, going to the default page. */
export async function chooserAfterSignIn(email: string, next: string): Promise<boolean> {
  if (next !== "/" && next !== "/today") return false;
  const { rows } = await asAdmin((db) =>
    db.query<{ ok: boolean }>(
      `select exists (select 1 from public.test_logins) and exists (
         select 1 from public.profiles p join auth.users u on u.id = p.id where lower(u.email) = $1 and p.role = 'owner') as ok`,
      [email.trim().toLowerCase()],
    ),
  );
  return rows[0]?.ok === true;
}
