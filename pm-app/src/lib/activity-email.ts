// "A sub signed in" email to the owner, when turned on (Sign-in activity page).
// Built-in database only, like the other emails. A database error throws (the caller retries).
import "server-only";
import { emailReady, publicUrl } from "./notify";

/** "failed" means try again later; "done" means sent, or nothing to send (turned off, not set up). */
export async function emailOwnerSubVisit(visitId: string, page: string): Promise<"done" | "failed"> {
  if (process.env.PM_LOCAL !== "1") return "done";
  const { asAdmin } = await import("./local/db");
  return asAdmin(async (db) => {
    let result: "done" | "failed" = "done";
    const { rows } = await db.query<{ on: boolean; sub_name: string | null; email: string; sub_id: string | null }>(
      `select coalesce((select email_on_sub_visit from public.company_settings limit 1), false) as on,
              s.name as sub_name, p.email, p.sub_id
         from public.visits v
         join public.profiles p on p.id = v.user_id
         left join public.subs s on s.id = p.sub_id
        where v.id = $1`,
      [visitId],
    );
    const v = rows[0];
    if (!v?.on) return "done";
    const owners = await db.query<{ email: string }>("select email from public.profiles where role = 'owner'");
    const who = v.sub_name || v.email;
    const subject = `${who} signed in to Job Manager`;
    const body = `${who} (${v.email}) just signed in.\n\nLooking at: ${page}\n\nSee what they look at and for how long:\n${publicUrl()}/activity\n\nTurn these emails off on the Sign-in activity page.`;
    const ready = emailReady();
    for (const o of owners.rows) {
      // On a retry, skip owners this visit's email already reached.
      const key = `sub_visit:${visitId}:${o.email}`;
      if ((await db.query("select 1 from public.email_log where dedupe_key = $1", [key])).rows.length) continue;
      let status: "sent" | "not_sent" | "failed" = "not_sent";
      let detail: string | null = ready.ready ? null : (ready.why ?? "Email isn't set up");
      if (ready.ready) {
        try {
          const { sendEmail } = await import("./local/online");
          await sendEmail(o.email, subject, body);
          status = "sent";
        } catch (e) {
          status = "failed";
          detail = (e as Error).message.slice(0, 300);
          result = "failed";
        }
      }
      // Only a sent email holds the "once per visit" key, so a failed try doesn't block the retry.
      await db.query(
        `insert into public.email_log (kind, to_email, subject, body, status, detail, dedupe_key, sub_id)
         values ('sub_visit', $1, $2, $3, $4, $5, $6, $7) on conflict (dedupe_key) do nothing`,
        [o.email, subject, body, status, detail, status === "sent" ? key : null, v.sub_id],
      );
    }
    return result;
  });
}
