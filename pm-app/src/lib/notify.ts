// Emails to subs. Every email is written to the email log (Settings > Emails),
// whether it went out or not, so you can always see what a sub was told.
//
// Emails only go out when the app is online (PM_ONLINE=1 with RESEND_API_KEY)
// and "Email subs" is on in Settings. On the PC they're logged as "not sent",
// and they are never sent later, so nobody gets a pile of old news.
import "server-only";
import type { EmailFile } from "./local/online";

export type SubEmail = {
  kind: string;
  subId: string;
  projectId?: string | null;
  subject: string;
  /** Plain text. A sign-in link is added at the end when linkPath is set. */
  body: string;
  /** Where the sign-in link lands, e.g. /sub/scopes/123. */
  linkPath?: string;
  /** The same key is never emailed twice (reminders, award notices). */
  dedupeKey?: string;
  /** Files to attach, like the signed contract as a PDF. */
  attachments?: EmailFile[];
};

type Result = { status: "sent" | "not_sent" | "failed" | "skipped"; detail?: string };

const localMode = () => process.env.PM_LOCAL === "1";
export const mailToLog = () => process.env.PM_MAIL_TO_LOG === "1";

/** Can this copy of the app actually send email right now? */
export function emailReady(): { ready: boolean; why?: string } {
  if (mailToLog()) return { ready: true };
  if (process.env.PM_ONLINE !== "1") return { ready: false, why: "The app isn't online yet. Emails start once it runs on Railway." };
  if (!process.env.RESEND_API_KEY) return { ready: false, why: "Email isn't set up yet (RESEND_API_KEY is missing)." };
  return { ready: true };
}

/** The public address for links in emails. */
export function publicUrl(fallbackOrigin?: string): string {
  return (process.env.APP_URL || fallbackOrigin || "http://localhost:3000").replace(/\/+$/, "");
}

/**
 * Email one sub. Never throws: a failed email must not break what the user
 * was doing. Returns what happened, for tests and messages.
 */
export async function emailSub(msg: SubEmail, origin?: string): Promise<Result> {
  if (!localMode()) return { status: "skipped", detail: "Email log needs the built-in database." };
  try {
    const { asAdmin } = await import("./local/db");
    return await asAdmin(async (db) => {
      if (msg.dedupeKey) {
        const seen = await db.query("select 1 from public.email_log where dedupe_key = $1", [msg.dedupeKey]);
        if (seen.rows.length) return { status: "skipped" as const, detail: "Already sent" };
      }
      const { rows } = await db.query<{ email: string | null; name: string; email_subs: boolean; co_name: string | null; co_phone: string | null; co_email: string | null }>(
        `select s.email, s.name, coalesce(c.email_subs, true) as email_subs, c.name as co_name, c.phone as co_phone, c.email as co_email
           from public.subs s left join public.company_settings c on true where s.id = $1`,
        [msg.subId],
      );
      const sub = rows[0];
      if (!sub) return { status: "skipped" as const, detail: "Sub not found" };
      const to = (sub.email ?? "").trim().toLowerCase();
      const log = async (status: "sent" | "not_sent" | "failed", detail: string | null, body: string) => {
        await db.query(
          `insert into public.email_log (kind, to_email, subject, body, status, detail, dedupe_key, sub_id, project_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (dedupe_key) do nothing`,
          [msg.kind, to || "(no email)", msg.subject, body, status, detail, msg.dedupeKey ?? null, msg.subId, msg.projectId ?? null],
        );
      };
      const base = publicUrl(origin);
      let body = `Hi ${sub.name},\n\n${msg.body.trim()}\n`;
      if (!to) {
        await log("not_sent", "This sub has no email on file.", body);
        return { status: "not_sent" as const, detail: "No email" };
      }
      if (!sub.email_subs) {
        await log("not_sent", "Emails to subs are turned off in Settings.", body);
        return { status: "not_sent" as const, detail: "Turned off" };
      }
      const ready = emailReady();
      if (!ready.ready) {
        await log("not_sent", ready.why ?? "Not set up", body);
        return { status: "not_sent" as const, detail: ready.why };
      }
      let link: string | null = null;
      if (msg.linkPath) {
        try {
          const { makeLoginLink } = await import("./local/online");
          link = await makeLoginLink(to, msg.linkPath, base, 24 * 7);
          body += `\nOpen it here (good for 7 days, use it once; the first time, it asks you to pick a password):\n${link}\n\nIf the link has been used, sign in at ${base}/login with this email and your password.\n`;
        } catch {
          body += `\nSign in at ${base}/login with this email and your password.\n`;
        }
      }
      // Who it's from and how to reach them. Replies go to the company email, never to the sending address.
      const from = sub.co_name && sub.co_name !== "Your Company" ? sub.co_name : null;
      const ask = [sub.co_email ? "reply to this email" : null, sub.co_phone ? `call ${sub.co_phone}` : null].filter(Boolean).join(" or ");
      body += `\n${ask ? `Questions? ${ask[0].toUpperCase()}${ask.slice(1)}.\n\n` : ""}Thanks${from ? `,\n${from}` : "."}`;
      // The log is visible in Settings. Never keep the sub's working sign-in link there.
      const logged = link ? body.replace(link, "(sign-in link)") : body;
      try {
        const { sendEmail } = await import("./local/online");
        await sendEmail(to, msg.subject, body, sub.co_email, msg.attachments);
        await log("sent", null, logged);
        return { status: "sent" as const };
      } catch (e) {
        await log("failed", (e as Error).message, logged);
        return { status: "failed" as const, detail: (e as Error).message };
      }
    });
  } catch (e) {
    console.error("[mail] could not log or send:", e);
    return { status: "failed", detail: (e as Error).message };
  }
}

export type StaffEmail = {
  kind: string;
  to: string;
  projectId?: string | null;
  subject: string;
  body: string;
  /** The same key is never emailed twice. */
  dedupeKey?: string;
  /** Files to attach, like the signed contract as a PDF. */
  attachments?: EmailFile[];
};

/**
 * Email someone on the team (Owner or Crew), e.g. a "Waiting on" reminder.
 * Logged in Settings > Emails like sub emails. Never throws.
 */
export async function emailStaff(msg: StaffEmail): Promise<Result> {
  if (!localMode()) return { status: "skipped", detail: "Email log needs the built-in database." };
  try {
    const { asAdmin } = await import("./local/db");
    return await asAdmin(async (db) => {
      if (msg.dedupeKey) {
        const seen = await db.query("select 1 from public.email_log where dedupe_key = $1", [msg.dedupeKey]);
        if (seen.rows.length) return { status: "skipped" as const, detail: "Already sent" };
      }
      const to = msg.to.trim().toLowerCase();
      const log = async (status: "sent" | "not_sent" | "failed", detail: string | null) => {
        await db.query(
          `insert into public.email_log (kind, to_email, subject, body, status, detail, dedupe_key, project_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (dedupe_key) do nothing`,
          [msg.kind, to || "(no email)", msg.subject, msg.body, status, detail, msg.dedupeKey ?? null, msg.projectId ?? null],
        );
      };
      if (!to) {
        await log("not_sent", "No email for this person.");
        return { status: "not_sent" as const, detail: "No email" };
      }
      const ready = emailReady();
      if (!ready.ready) {
        await log("not_sent", ready.why ?? "Not set up");
        return { status: "not_sent" as const, detail: ready.why };
      }
      try {
        const { sendEmail } = await import("./local/online");
        await sendEmail(to, msg.subject, msg.body, null, msg.attachments);
        await log("sent", null);
        return { status: "sent" as const };
      } catch (e) {
        await log("failed", (e as Error).message);
        return { status: "failed" as const, detail: (e as Error).message };
      }
    });
  } catch (e) {
    console.error("[mail] could not log or send:", e);
    return { status: "failed", detail: (e as Error).message };
  }
}

export type OwnerEmail = {
  kind: string;
  projectId: string;
  subject: string;
  /** Plain text. A sign-in link is added at the end when linkPath is set. */
  body: string;
  /** Where the sign-in link lands, e.g. /portal/change-orders/123. */
  linkPath?: string;
  dedupeKey?: string;
  /** Files to attach, like the signed contract as a PDF. */
  attachments?: EmailFile[];
};

/**
 * Email the building owner (the job's client) about their job: contract to
 * sign, change order to approve, invoice sent. Logged in Settings > Emails.
 * Never throws: a failed email must not stop what staff were doing.
 */
export async function emailOwner(msg: OwnerEmail, origin?: string): Promise<Result> {
  if (!localMode()) return { status: "skipped", detail: "Email log needs the built-in database." };
  try {
    const { asAdmin } = await import("./local/db");
    return await asAdmin(async (db) => {
      if (msg.dedupeKey) {
        const seen = await db.query("select 1 from public.email_log where dedupe_key = $1", [msg.dedupeKey]);
        if (seen.rows.length) return { status: "skipped" as const, detail: "Already sent" };
      }
      const { rows } = await db.query<{ email: string | null; name: string | null; company: string | null }>(
        `select c.email, c.name, (select name from public.company_settings limit 1) as company
           from public.projects p left join public.clients c on c.id = p.client_id where p.id = $1`,
        [msg.projectId],
      );
      const owner = rows[0];
      if (!owner) return { status: "skipped" as const, detail: "Job not found" };
      const to = (owner.email ?? "").trim().toLowerCase();
      const company = owner.company && owner.company !== "Your Company" ? owner.company : "Your builder";
      const log = async (status: "sent" | "not_sent" | "failed", detail: string | null, body: string) => {
        await db.query(
          `insert into public.email_log (kind, to_email, subject, body, status, detail, dedupe_key, project_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (dedupe_key) do nothing`,
          [msg.kind, to || "(no email)", msg.subject, body, status, detail, msg.dedupeKey ?? null, msg.projectId],
        );
      };
      let body = `Hi ${owner.name ?? "there"},\n\n${msg.body.trim()}\n`;
      if (!to) {
        await log("not_sent", "This job has no owner with an email.", body);
        return { status: "not_sent" as const, detail: "No email" };
      }
      const ready = emailReady();
      if (!ready.ready) {
        await log("not_sent", ready.why ?? "Not set up", body);
        return { status: "not_sent" as const, detail: ready.why };
      }
      const base = publicUrl(origin);
      let link: string | null = null;
      if (msg.linkPath) {
        try {
          const { makeLoginLink } = await import("./local/online");
          link = await makeLoginLink(to, msg.linkPath, base, 24 * 7);
          body += `\nOpen it in your owner portal (good for 7 days, use it once; the first time, it asks you to pick a password):\n${link}\n\nIf the link has been used, sign in at ${base}/login with this email and your password.\n`;
        } catch {
          body += `\nSign in to your owner portal at ${base}/login with this email and your password.\n`;
        }
      }
      body += `\nThanks,\n${company}`;
      const logged = link ? body.replace(link, "(sign-in link)") : body;
      try {
        const { sendEmail } = await import("./local/online");
        await sendEmail(to, msg.subject, body, null, msg.attachments);
        await log("sent", null, logged);
        return { status: "sent" as const };
      } catch (e) {
        await log("failed", (e as Error).message, logged);
        return { status: "failed" as const, detail: (e as Error).message };
      }
    });
  } catch (e) {
    console.error("[mail] could not log or send:", e);
    return { status: "failed", detail: (e as Error).message };
  }
}

/** Tell everyone with the Owner role (staff) about something an owner did in the portal. */
export async function emailStaffOwners(msg: Omit<StaffEmail, "to">): Promise<void> {
  if (!localMode()) return;
  try {
    const { asAdmin } = await import("./local/db");
    const { rows } = await asAdmin((db) => db.query<{ email: string }>("select email from public.profiles where role = 'owner' and email is not null"));
    for (const r of rows) await emailStaff({ ...msg, to: r.email, dedupeKey: msg.dedupeKey ? `${msg.dedupeKey}:${r.email}` : undefined });
  } catch (e) {
    console.error("[mail] could not email staff:", e);
  }
}
