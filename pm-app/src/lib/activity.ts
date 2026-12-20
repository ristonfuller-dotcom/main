// Sign-in activity for the owner: who is on now, recent visits and sign-ins.
// The database keeps it (supabase/migrations/*_sign_in_activity.sql); this file
// reads it and puts names on it. Only the owner can read these tables.
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** Someone counts as "on now" if their browser checked in within this long. */
export const ON_NOW_SECONDS = 120;

export type VisitPage = { path: string; title: string | null; first_at: string; last_at: string; active_seconds: number };
export type Visit = {
  id: string;
  user_id: string;
  role: string;
  started_at: string;
  last_seen_at: string;
  active_seconds: number;
  current_page: string | null;
  name: string;
  email: string;
  pages: VisitPage[];
};
export type SignIn = { id: number; user_id: string; at: string; how: string; name: string; email: string; role: string };

/** "45 sec", "12 min", "1 hr 5 min". */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} hr ${rest} min` : `${h} hr`;
}

/** Is this visit still going (checked in within ON_NOW_SECONDS of `now`)? */
export function isOnNow(lastSeenAt: string, now: Date = new Date()): boolean {
  return now.getTime() - new Date(lastSeenAt).getTime() <= ON_NOW_SECONDS * 1000;
}

/** How long a visit has lasted, start to last check-in (at least a minute once it has begun). */
export function visitLength(v: { started_at: string; last_seen_at: string }): number {
  return Math.max(60, (new Date(v.last_seen_at).getTime() - new Date(v.started_at).getTime()) / 1000);
}

/** A page's name for the list: its title without " · Job Manager", or its address. */
export function pageName(p: { title: string | null; path: string }): string {
  const t = (p.title ?? "").replace(/\s*·\s*Job Manager\s*$/, "").trim();
  return t || p.path;
}

export const ROLE_WORD: Record<string, string> = { owner: "Owner", crew: "Crew", sub: "Sub", client: "Client" };

/** Names for people: a sub's company, a client's name, or the person's own name or email. */
async function namesFor(supabase: DB, userIds: string[]) {
  const out = new Map<string, { name: string; email: string; role: string }>();
  if (!userIds.length) return out;
  const { data: people } = await supabase.from("profiles").select("id, email, full_name, role, sub_id, client_id").in("id", userIds);
  const subIds = [...new Set((people ?? []).map((p) => p.sub_id as string | null).filter(Boolean))] as string[];
  const clientIds = [...new Set((people ?? []).map((p) => p.client_id as string | null).filter(Boolean))] as string[];
  const [{ data: subs }, { data: clients }] = await Promise.all([
    subIds.length ? supabase.from("subs").select("id, name").in("id", subIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    clientIds.length ? supabase.from("clients").select("id, name").in("id", clientIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const clientName = new Map((clients ?? []).map((c) => [c.id as string, c.name as string]));
  for (const p of people ?? []) {
    const email = p.email as string;
    const name =
      (p.role === "sub" && p.sub_id && subName.get(p.sub_id as string)) ||
      (p.role === "client" && p.client_id && clientName.get(p.client_id as string)) ||
      (p.full_name as string | null) ||
      email;
    out.set(p.id as string, { name, email, role: p.role as string });
  }
  return out;
}

/** The owner's test logins (Test Sub, Test Owner): left out of activity. Empty if the table isn't there. */
async function testLoginIds(supabase: DB): Promise<Set<string>> {
  const { data, error } = await supabase.from("test_logins").select("user_id");
  return new Set(error ? [] : ((data ?? []) as { user_id: string }[]).map((r) => r.user_id));
}

/** Visits that checked in within the last `days` days, newest first, with their pages. */
export async function loadVisits(supabase: DB, opts: { days?: number; onNowOnly?: boolean } = {}): Promise<Visit[]> {
  const since = opts.onNowOnly
    ? new Date(Date.now() - ON_NOW_SECONDS * 1000).toISOString()
    : new Date(Date.now() - (opts.days ?? 30) * 86400000).toISOString();
  const { data: visits, error } = await supabase
    .from("visits")
    .select("id, user_id, role, started_at, last_seen_at, active_seconds, current_page")
    .gte("last_seen_at", since)
    .order("last_seen_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(`Couldn't read sign-in activity: ${error.message}`);
  const tests = await testLoginIds(supabase);
  const list = ((visits ?? []) as Omit<Visit, "name" | "email" | "pages">[]).filter((v) => !tests.has(v.user_id));
  const ids = list.map((v) => v.id);
  const [names, pagesRes] = await Promise.all([
    namesFor(supabase, [...new Set(list.map((v) => v.user_id))]),
    ids.length
      ? supabase.from("visit_pages").select("visit_id, path, title, first_at, last_at, active_seconds").in("visit_id", ids).order("first_at")
      : Promise.resolve({ data: [] as (VisitPage & { visit_id: string })[] }),
  ]);
  const pages = (pagesRes.data ?? []) as (VisitPage & { visit_id: string })[];
  return list.map((v) => ({
    ...v,
    name: names.get(v.user_id)?.name ?? "Someone",
    email: names.get(v.user_id)?.email ?? "",
    pages: pages.filter((p) => p.visit_id === v.id),
  }));
}

/** Sign-ins in the last `days` days, newest first. */
export async function loadSignIns(supabase: DB, days = 30): Promise<SignIn[]> {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const { data, error } = await supabase.from("sign_ins").select("id, user_id, at, how").gte("at", since).order("at", { ascending: false }).limit(500);
  if (error) throw new Error(`Couldn't read sign-ins: ${error.message}`);
  const tests = await testLoginIds(supabase);
  const rows = ((data ?? []) as { id: number; user_id: string; at: string; how: string }[]).filter((r) => !tests.has(r.user_id));
  const names = await namesFor(supabase, [...new Set(rows.map((r) => r.user_id))]);
  return rows.map((r) => ({
    ...r,
    name: names.get(r.user_id)?.name ?? "Someone",
    email: names.get(r.user_id)?.email ?? "",
    role: names.get(r.user_id)?.role ?? "",
  }));
}
