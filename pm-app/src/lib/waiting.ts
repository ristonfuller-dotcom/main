// The "Waiting on" list: outside things (DNR, DEC, the bank, the engineer)
// that need one of us to act. Every item has one owner, a due date and the
// email it came from. Owners are emailed when handed an item, the day before
// it's due and every morning it's late, so nothing slips between people.
// Tracked emails are the exception: they show in the app but send no reminders.
import { date, todayLocal, APP_TIME_ZONE } from "./format";
import type { EmailState } from "./email-track";

export type WaitingItem = {
  id: string;
  project_id: string | null;
  title: string;
  details: string | null;
  owner_id: string | null;
  waiting_for: string | null;
  contact: string | null;
  link: string | null;
  due_date: string | null;
  done_at: string | null;
  /** Set when the item is an email thread (see EMAIL_TAG). */
  email_state?: EmailState | null;
  email_from?: string | null;
  email_subject?: string | null;
  email_at?: string | null;
};

export type WaitingState = "late" | "today" | "soon" | "later" | "no_date";

/** How urgent an open item is. Soon = due in the next 3 days. */
export function waitingState(due: string | null, today: string, in3: string): WaitingState {
  if (!due) return "no_date";
  if (due < today) return "late";
  if (due === today) return "today";
  if (due <= in3) return "soon";
  return "later";
}

/** Open items in the order to work them: late first, then by due date, undated last. */
export function sortWaiting<T extends { due_date: string | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
}

/** A plain line for the due date: "3 days late", "due today", "due Dec 18". */
export function dueText(due: string | null, today: string): string {
  if (!due) return "no due date";
  if (due === today) return "due today";
  const days = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${due}T12:00:00Z`)) / 86400000);
  if (days > 0) return `${days} day${days > 1 ? "s" : ""} late (was due ${date(due)})`;
  if (days === -1) return "due tomorrow";
  return `due ${date(due)}`;
}

/** dueText without the "(was due ...)" part, for subjects and lists. */
export const shortDue = (due: string | null, today: string) => dueText(due, today).replace(/ \(was due .*\)$/, "");

/** Only an http(s) address is kept as a link; anything else is dropped. */
export function cleanLink(v: string | null): string | null {
  if (!v) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The email an owner gets. Everything they need to act without asking anyone. */
export function waitingEmailBody(
  i: Pick<WaitingItem, "id" | "title" | "details" | "waiting_for" | "contact" | "link" | "due_date" | "email_state">,
  o: { ownerName: string; job: string | null; lead: string; base: string; today: string },
): string {
  const lines = [
    `Hi ${o.ownerName},`,
    "",
    o.lead,
    "",
    `What's needed: ${i.title}`,
    o.job ? `Job: ${o.job}` : null,
    i.waiting_for ? `Who needs it: ${i.waiting_for}` : null,
    i.contact ? `Contact: ${i.contact}` : null,
    `When: ${dueText(i.due_date, o.today)}`,
    i.details ? `\nWhat it is:\n${i.details}` : null,
    i.link ? `\nThe original email or page:\n${i.link}` : null,
    "",
    `Open it, add a note, hand it off or mark it done here:\n${o.base}/waiting/${i.id}`,
    // Tracked emails send no reminders, so don't promise any.
    i.email_state ? null : "\nYou get one email the day before it's due and one every morning it's late, until it's done or handed to someone else.",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

/** Hour of day (0-23) in the business's time zone. */
function localHour(): number {
  return Number(new Date().toLocaleString("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", hour12: false })) % 24;
}

type Row = WaitingItem & { owner_email: string | null; owner_name: string | null; job: string | null };

const openSql = `
  select w.id, w.project_id, w.title, w.details, w.owner_id, w.waiting_for, w.contact, w.link,
         w.due_date::text as due_date, w.done_at, w.email_state, p.email as owner_email,
         coalesce(nullif(p.full_name, ''), p.email) as owner_name, j.name as job
    from public.waiting_items w
    left join public.profiles p on p.id = w.owner_id
    left join public.projects j on j.id = w.project_id`;

/** Email the new owner when an item is handed to them (not when you take it yourself). */
export async function emailWaitingHandoff(itemId: string, byUserId: string, base: string): Promise<void> {
  if (process.env.PM_LOCAL !== "1") return;
  const { asAdmin } = await import("./local/db");
  const { emailStaff } = await import("./notify");
  const rows = (await asAdmin((db) => db.query<Row>(`${openSql} where w.id = $1 and w.done_at is null`, [itemId]))).rows;
  const i = rows[0];
  if (!i || !i.owner_id || i.owner_id === byUserId || !i.owner_email) return;
  const by = (await asAdmin((db) => db.query<{ n: string }>("select coalesce(nullif(full_name, ''), email) as n from public.profiles where id = $1", [byUserId]))).rows[0]?.n ?? "Someone";
  const today = todayLocal();
  await emailStaff({
    kind: "waiting_handoff",
    to: i.owner_email,
    projectId: i.project_id,
    subject: `You have this now: ${i.title}${i.due_date ? ` (${shortDue(i.due_date, today)})` : ""}`,
    body: waitingEmailBody(i, { ownerName: i.owner_name ?? "", job: i.job, base, today, lead: `${by} handed this to you in Job Manager. It's yours until it's done or you hand it to someone else.` }),
  });
}

/**
 * The morning round: "due tomorrow" and "late" emails to each item's owner.
 * Runs with the hourly reminder timer; waits until 7 AM local time and sends
 * each email once a day at most. Tracked emails are left out: the owner shelved
 * email reminders for them (Dec 30, 2026).
 */
export async function runWaitingReminders(base: string, opts: { anyHour?: boolean } = {}): Promise<{ sent: number }> {
  if (process.env.PM_LOCAL !== "1") return { sent: 0 };
  if (!opts.anyHour && localHour() < 7) return { sent: 0 };
  const { asAdmin } = await import("./local/db");
  const { emailStaff } = await import("./notify");
  const today = todayLocal();
  const tomorrow = todayLocal(1);
  const rows = (await asAdmin((db) =>
    db.query<Row>(`${openSql} where w.done_at is null and w.email_key is null and w.owner_id is not null and w.due_date is not null and w.due_date <= $1::date`, [tomorrow]),
  )).rows;
  let sent = 0;
  for (const i of rows) {
    if (!i.owner_email) continue;
    const late = i.due_date! < today;
    if (!late && i.due_date !== tomorrow) continue; // due today: the day-before email already went
    const r = await emailStaff({
      kind: late ? "waiting_late" : "waiting_due",
      to: i.owner_email,
      projectId: i.project_id,
      subject: late ? `LATE: ${i.title} (${shortDue(i.due_date, today)})` : `Due tomorrow: ${i.title}`,
      body: waitingEmailBody(i, {
        ownerName: i.owner_name ?? "",
        job: i.job,
        base,
        today,
        lead: late ? "This is late and it's on you. Do it today, or hand it to whoever can, or change the date." : "This is due tomorrow and it's on you.",
      }),
      dedupeKey: late ? `waiting_late:${i.id}:${i.owner_id}:${today}` : `waiting_due:${i.id}:${i.owner_id}:${i.due_date}`,
    });
    if (r.status === "sent") sent++;
  }
  return { sent };
}
