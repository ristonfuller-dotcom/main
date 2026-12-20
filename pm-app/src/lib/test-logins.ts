// Test logins (owner only, built-in database mode): the owner's own Test Sub and Test Owner
// accounts, registered once, then opened from the chooser without signing out.
// Security notes: every check uses the person actually signed in (never the account being
// viewed), only accounts the owner registered can be viewed, and an account can only be
// registered if its email is one of the owner's own "+" addresses (owner+anything@same domain),
// so a real sub's or client's login can never be picked.
import "server-only";
import { asAdmin } from "@/lib/local/db";
import { signedInUserId } from "@/lib/local/client";
import { isOwnerAlias, type TestKind } from "@/lib/local/view-as";

export { isOwnerAlias };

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
  if (!/^[0-9a-f-]{36}$/i.test(recordId)) return "That record isn't there anymore.";
  try {
    await asAdmin((db) =>
      db.transaction(async (tx) => {
        // Any problem throws, so the whole setup is undone (no stray login is left behind).
        const fail = (msg: string): never => {
          throw new SetupProblem(msg);
        };
        const table = kind === "sub" ? "public.subs" : "public.clients";
        const rec = (await tx.query<{ email: string | null }>(`select email from ${table} where id = $1`, [recordId])).rows[0];
        if (!rec) fail("That record isn't there anymore.");
        if (!isOwnerAlias(owner.email, rec!.email)) fail("Only a record with one of your own + email addresses can be a test login.");
        const email = rec!.email!.trim().toLowerCase();
        // The email must belong to this one record only, across subs and clients.
        const uses = await tx.query<{ n: number }>(
          "select (select count(*) from public.subs where lower(email) = $1) + (select count(*) from public.clients where lower(email) = $1) as n",
          [email],
        );
        if (Number(uses.rows[0]?.n ?? 0) !== 1) fail("More than one sub or client uses that email. Give the test one its own address first.");
        let uid = (await tx.query<{ id: string }>("select id from auth.users where lower(email) = $1", [email])).rows[0]?.id;
        // No login yet: make one. Signing up links it to the record with the same email.
        uid ??= (await tx.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
        const prof = (await tx.query<{ role: string; sub_id: string | null; client_id: string | null }>(
          "select role::text as role, sub_id, client_id from public.profiles where id = $1",
          [uid],
        )).rows[0];
        const linked = kind === "sub" ? prof?.role === "sub" && prof.sub_id === recordId : prof?.role === "client" && prof.client_id === recordId;
        if (!linked) fail("That login is set up as something else, so it can't be a test login.");
        await tx.query(
          `insert into public.test_logins (kind, user_id, record_id, added_by) values ($1, $2, $3, $4)
           on conflict (kind) do update set user_id = excluded.user_id, record_id = excluded.record_id, added_by = excluded.added_by, added_at = now()`,
          [kind, uid, recordId, owner.id],
        );
      }),
    );
    return null;
  } catch (e) {
    if (e instanceof SetupProblem) return e.message;
    throw e;
  }
}

class SetupProblem extends Error {}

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
