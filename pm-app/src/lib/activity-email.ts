// "A sub signed in" email to the owner, when turned on (Sign-in activity page).
// Built-in database only, like the other emails. Never throws.
import "server-only";
import { emailReady, publicUrl } from "./notify";

export async function emailOwnerSubVisit(visitId: string, page: string): Promise<void> {
  if (process.env.PM_LOCAL !== "1") return;
  const { asAdmin } = await import("./local/db");
  await asAdmin(async (db) => {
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
    if (!v?.on) return;
    const owners = await db.query<{ email: string }>("select email from public.profiles where role = 'owner'");
    const who = v.sub_name || v.email;
    const subject = `${who} signed in to Job Manager`;
    const body = `${who} (${v.email}) just signed in.\n\nFirst page: ${page}\n\nSee what they look at and for how long:\n${publicUrl()}/activity\n\nTurn these emails off on the Sign-in activity page.`;
    const ready = emailReady();
    for (const o of owners.rows) {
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
        }
      }
      await db.query(
        `insert into public.email_log (kind, to_email, subject, body, status, detail, dedupe_key, sub_id)
         values ('sub_visit', $1, $2, $3, $4, $5, $6, $7) on conflict (dedupe_key) do nothing`,
        [o.email, subject, body, status, detail, `sub_visit:${visitId}:${o.email}`, v.sub_id],
      );
    }
  });
}
