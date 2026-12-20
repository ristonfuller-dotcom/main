// Test logins: the owner, still signed in as themself, can look at Job Manager as their
// Test Sub or Test Owner account. The owner's own sign-in cookie never changes; a second
// signed cookie says "viewing as". It only counts together with the owner's own sign-in,
// only for an account the owner registered as a test login, and only while the owner is
// still the owner. "Back to Job Manager" just deletes it.
import "server-only";
import { asAdmin } from "./db";
import { readFor, signFor } from "./session";

export const VIEW_AS_COOKIE = "pm_view_as";
const PURPOSE = "view-as";
/** A test view lasts at most 12 hours; after that you're simply yourself again. */
export const VIEW_AS_SECONDS = 12 * 60 * 60;
const UUID = /^[0-9a-f-]{36}$/i;

export type TestKind = "sub" | "client";
export const TEST_LABEL: Record<TestKind, string> = { sub: "Test Sub", client: "Test Owner" };

export function signViewAs(ownerId: string, testUserId: string): string {
  return signFor(PURPOSE, [ownerId, testUserId], VIEW_AS_SECONDS);
}

/** The owner and test account in a valid cookie, or null. Signature and expiry only. */
export function readViewAs(value: string | undefined): { ownerId: string; testUserId: string } | null {
  const f = readFor(PURPOSE, value, 2);
  if (!f || !UUID.test(f[0]) || !UUID.test(f[1])) return null;
  return { ownerId: f[0], testUserId: f[1] };
}

/**
 * Who to act as, given the signed-in user and the "view as" cookie. Returns the test
 * account only when: the cookie was made for this signed-in user; that user is still the
 * owner; the account is still a registered test login; it is still linked, with the right
 * role, to the exact sub or client record it was registered for; and that record's email
 * and the login's email are both still one of the owner's own + addresses. Anything else:
 * the owner is simply themself.
 */
export async function effectiveUser(signedInId: string, cookie: string | undefined): Promise<{ id: string; kind: TestKind } | null> {
  const v = readViewAs(cookie);
  if (!v || v.ownerId !== signedInId || v.testUserId === signedInId) return null;
  const { rows } = await asAdmin((db) =>
    db.query<{ kind: TestKind; owner_email: string; login_email: string; record_email: string | null }>(
      `select t.kind, ou.email as owner_email, tu.email as login_email,
              case when t.kind = 'sub' then s.email else c.email end as record_email
         from public.test_logins t
         join public.profiles o on o.id = $1 and o.role = 'owner'
         join auth.users ou on ou.id = o.id
         join public.profiles p on p.id = t.user_id
         join auth.users tu on tu.id = t.user_id
         left join public.subs s on t.kind = 'sub' and s.id = t.record_id
         left join public.clients c on t.kind = 'client' and c.id = t.record_id
        where t.user_id = $2
          and ((t.kind = 'sub' and p.role = 'sub' and p.sub_id = t.record_id)
            or (t.kind = 'client' and p.role = 'client' and p.client_id = t.record_id))`,
      [signedInId, v.testUserId],
    ),
  );
  const r = rows[0];
  if (!r || !isOwnerAlias(r.owner_email, r.record_email) || !isOwnerAlias(r.owner_email, r.login_email)) return null;
  return { id: v.testUserId, kind: r.kind };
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
